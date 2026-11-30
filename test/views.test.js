import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import * as garden from '../js/garden.js';

// Exercise the actual page renderers without starting authentication or polling.
const source=readFileSync(new URL('../js/script.js',import.meta.url),'utf8').replace(/^import [^\n]*\n/,'').split('const landingRoute=')[0];
function page(role='Staff') {
  const context=createContext({...garden,URLSearchParams,location:{search:''},window:{addEventListener(){}},document:{addEventListener(){}}});
  runInContext(source,context);
  const state={today:'2026-10-23',user:{user_id:2,role,full_name:'Garden Staff'},users:[{user_id:2,role:'Staff',full_name:'Garden Staff',active:1},{user_id:3,role:'Staff',full_name:'Other Staff',active:1}],plots:[],cycles:[],adjustments:[],plants:[{plant_id:1,crop_name:'Tomato',variety:'Cherry'},{plant_id:2,crop_name:'Tomato',variety:'Beefsteak'}],tasks:[
    {task_id:1,plot_id:1,plot_code:'GH-01',zone:'Greenhouse',task_type:'Manual watering',assigned_staff_id:2,assigned_staff:'Garden Staff',status:'Pending',scheduled_date:'2026-10-22',scheduled_time:'08:00'},
    {task_id:2,plot_id:2,plot_code:'GH-02',zone:'Greenhouse',task_type:'Manual watering',assigned_staff_id:3,assigned_staff:'Other Staff',status:'Pending',scheduled_date:'2026-10-22',scheduled_time:'08:00'}
  ]};
  context.fixture=state;runInContext('state=fixture',context);
  return code=>runInContext(code,context);
}

test('overdue tasks stay visible without completion or takeover actions in either role',()=>{
  for(const role of ['Staff','Admin']) {
    const render=page(role),html=render("taskFilter='Missed'; tasksPage()");
    assert.match(html,/GH-01/);
    assert.doesNotMatch(html,/class="task-group"|data-action="complete"|data-action="takeover"|>Pending</);
    assert.doesNotMatch(render('dashboard()'),/data-action="complete"|>View notifications</);
  }
  const render=page();
  assert.match(render("state.tasks[0].scheduled_date=state.today;taskDetails(state.tasks[0])"),/data-action="complete"/);
});

test('admin can filter all assignments and read escaped weather observations',()=>{
  const render=page('Admin');
  assert.match(render("taskFilter='Missed'; tasksPage()"),/GH-02/);
  const filtered=render("staffFilter='2'; tasksPage()");
  assert.match(filtered,/GH-01/);assert.doesNotMatch(filtered,/GH-02/);
  const detail=render("state.adjustments=[{task_id:1,action:'Skip',full_name:'Garden Staff',reason:'Rain <today>',previous_schedule:'2026-10-22 08:00'}];taskDetails(state.tasks[0])");
  assert.match(detail,/Rain &lt;today&gt;/);assert.doesNotMatch(detail,/data-action="complete"|data-action="adjust"/);
});

test('crop search matches varieties and clearing it restores the full catalog for both roles',()=>{
  for(const role of ['Staff','Admin']) {
    const render=page(role);
    const result=render("cropSearch='CHERRY'; inventoryPage()").split('id="crop-results"')[1];
    assert.match(result,/Cherry/);assert.doesNotMatch(result,/Beefsteak/);
    assert.match(render("cropSearch=''; inventoryPage()").split('id="crop-results"')[1],/Beefsteak/);
    assert.match(render("cropSearch='unknown'; inventoryPage()"),/No crops match/);
    assert.doesNotMatch(render('inventoryPage()'),/datalist|list="crop-options"/);
  }
});

test('default task list shows overdue work without date groups for both roles',()=>{
  for(const role of ['Staff','Admin']) {
    const render=page(role),html=render('tasksPage()');
    assert.match(html,/GH-01/);assert.match(html,/1 day overdue/);
    assert.match(html,/data-id="Assigned"/);
    assert.doesNotMatch(html,/task-group|This week|Next week|data-id="Open"/);
  }
  const render=page();
  assert.match(render('state.tasks=[];tasksPage()'),/Nothing due today/);
  assert.match(render("state.tasks=[{task_id:5,plot_id:1,plot_code:'FUTURE',task_type:'Harvest',assigned_staff_id:2,status:'Pending',scheduled_date:'2026-10-24',scheduled_time:'09:00'}];tasksPage()"),/Nothing due today.*FUTURE.*>Assigned</s);
});

test('both roles have four care drilldowns and admins have labeled daily progress',()=>{
  for(const role of ['Staff','Admin']) {
    const render=page(role),html=render('dashboard()');
    assert.equal((html.match(/data-action="stat-plots"/g)||[]).length,4);
    for(const label of ['Awaiting water','Awaiting fertilizer','Awaiting harvest','Available plots'])assert.ok(html.includes(label));
    assert.doesNotMatch(html,/Watered plots|Harvested crops/);
    if(role==='Admin')assert.match(html,/<progress value="0" max="1" aria-label="Garden Staff: 0 of 0 assignments completed today"/);
  }
});

test('greenhouse interior shows separate crops and rectangular editable beds',()=>{
  const render=page('Admin');
  render(`state.plots=[
    {plot_id:30,plot_code:'HOUSE',zone:'Greenhouse',occupancy_status:'Vacant',map_slot:26},
    {plot_id:1,plot_code:'BED-A',zone:'Greenhouse',parent_plot_id:30,occupancy_status:'Occupied',map_x:8,map_y:12,map_w:38,map_h:32},
    {plot_id:2,plot_code:'BED-B',zone:'Greenhouse',parent_plot_id:30,occupancy_status:'Occupied',map_x:50,map_y:12,map_w:38,map_h:32}];
    state.cycles=[{cycle_id:1,current_plot_id:1,crop_name:'Tomato'},{cycle_id:2,current_plot_id:2,crop_name:'Chili'}]`);
  assert.equal((render('gardenMap()').match(/class="map-plot /g)||[]).length,1);
  assert.equal(render("search='Chili';matchesPlot(state.plots[0])"),true);
  assert.equal(render("search='Unknown crop';matchesPlot(state.plots[0])"),false);
  render("search=''");
  const inside=render("location.search='?greenhouse=30';editingMap=true;mapEditId=2;plotsPage()");
  assert.equal((inside.match(/class="map-plot /g)||[]).length,2);
  assert.match(inside,/Tomato/);assert.match(inside,/Chili/);assert.match(inside,/Add bed/);assert.match(inside,/Back to garden/);
  assert.doesNotMatch(inside,/<circle|REST/);
  assert.equal((inside.match(/class="plot-handle/g)||[]).length,4);
  assert.equal(render("location.search='?id=1';greenhouse().plot_id"),30);
});

test('removing an account opens a confirmation instead of submitting immediately',()=>{
  const render=page('Admin');
  const modal=JSON.parse(render("let captured;modal=(...args)=>{captured=args};openForm('remove-user',3);JSON.stringify(captured)"));
  assert.equal(modal[0],'Remove account?');
  assert.match(modal[1],/Other Staff.*cannot be undone/);
  assert.equal(modal[3],'remove-user');assert.equal(modal[5],'Remove account');
});


test('zone filters update existing plots without rebuilding or moving the selected map',()=>{
  const render=page('Admin');
  const result=render(`state.plots=[{plot_id:1,zone:'Greenhouse',plot_code:'GH-01'},{plot_id:2,zone:'Outdoor',plot_code:'OP-01'}];
    const plots=state.plots.map(p=>({dataset:{id:String(p.plot_id)},classList:{toggle(name,value){this[name]=value}}}));
    const buttons=['All zones','Greenhouse','Outdoor'].map(zone=>({dataset:{id:zone},classList:{toggle(name,value){this[name]=value}},setAttribute(name,value){this[name]=value}}));
    document.querySelectorAll=selector=>selector==='.map-plot'?plots:buttons;
    renderMain=()=>{throw new Error('Map must not be rebuilt')};zoomMap=()=>{throw new Error('Camera must not move')};
    mapPan={x:47,y:-25};mapZoom=1.5;zone='Outdoor';filterMap();
    JSON.stringify({dimmed:plots.map(p=>p.classList.dimmed),pressed:buttons.map(b=>b['aria-pressed']),pan:mapPan,zoom:mapZoom})`);
  assert.deepEqual(JSON.parse(result),{dimmed:[true,false],pressed:['false','false','true'],pan:{x:47,y:-25},zoom:1.5});
});


test('map editing and removal controls are separate from plot details and staff views',()=>{
  const render=page('Admin');
  render("state.plots=[{plot_id:1,plot_code:'GH-01',zone:'Greenhouse',map_slot:1,occupancy_status:'Vacant',map_x:10,map_y:20,map_w:15,map_h:10},{plot_id:2,plot_code:'REMOVED',zone:'Outdoor',removed_at:'2026-10-26',map_slot:2}]");
  const normal=render('plotsPage()');
  assert.match(normal,/Edit map/);assert.doesNotMatch(normal,/plot-handle|map-edit-toolbar|REMOVED|data-action="new-plot"/);
  const edit=render('editingMap=true;mapEditId=1;plotsPage()');
  assert.match(edit,/Done editing map/);assert.match(edit,/map-edit-toolbar/);assert.match(edit,/data-action="new-plot"/);
  assert.equal((edit.match(/class="plot-handle/g)||[]).length,4);
  assert.match(edit,/x="100" y="140" width="150" height="70"/);
  assert.doesNotMatch(page('Staff')('plotsPage()'),/data-action="map-edit"|data-action="new-plot"|data-action="remove-plot"/);
});


test('plot photos use the authenticated endpoint and the picker stays in the details editor',()=>{
  const render=page('Admin');
  render("location.search='?id=2';state.plots=[{plot_id:2,plot_code:'GH-02',has_photo:true,photo_version:3}]");
  assert.match(render("plotFacts({crop_name:'Tomato'},state.plots[0])"),/src="\/api\/plot-photo\?id=2&amp;v=3"/);
  for(const plot of ['undefined','{has_photo:false}']) {
    const empty=render(`plotFacts({crop_name:'Tomato'},${plot})`);
    assert.match(empty,/No Image Available/);assert.match(empty,/<svg aria-hidden="true"/);assert.doesNotMatch(empty,/<img/);
  }
  const editor=render("plotEditor({description:'Growing well'})");
  assert.match(editor,/id="plot-photo-file" type="file" accept="image\/jpeg,image\/png,image\/webp"/);
  assert.match(editor,/Remove Image/);assert.doesNotMatch(editor,/data-action="remove-plot"/);
  assert.match(render("state.plots[0].has_photo=false;plotEditor({description:'Growing well'})"),/No Image Available/);
  assert.doesNotMatch(editor,/default image|testinglang/);
});

test('removing a photo clears the preview and submits a versioned deletion',async()=>{
  const render=page('Admin');
  await render(`
    const elements={};
    document.querySelector=selector=>elements[selector]??=( {value:'',addEventListener(event,handler){this[event]=handler}} );
    FormData=class { *[Symbol.iterator](){} };
    let submitted;
    api=async(action,values)=>{submitted=values};refresh=async()=>{};toast=()=>{};
    bindPlotEditor({plot_id:2,plot_code:'GH-02',has_photo:true,photo_version:3},{});
    elements['#plot-photo-reset'].click();
    elements['#plot-edit-form'].submit({preventDefault(){},currentTarget:{querySelector:document.querySelector}});
  `);
  assert.match(render("elements['#plot-photo-preview'].innerHTML"),/No Image Available/);
  assert.doesNotMatch(render("elements['#plot-photo-preview'].innerHTML"),/<img/);
  assert.equal(render('submitted.photo_data'),null);
  assert.equal(render('submitted.photo_version'),3);
});

test('photo picker rejects unsupported files and oversized originals before decoding',async()=>{
  const render=page('Admin');
  await assert.rejects(render("preparePlotPhoto({type:'image/svg+xml',size:100})"),/Choose a JPG/);
  await assert.rejects(render("preparePlotPhoto({type:'image/jpeg',size:11*1024*1024})"),/up to 10 MB/);
});

test('reports list each staff member for admins and stay closed to staff',()=>{
  const html=page('Admin')('reportsPage()');
  assert.match(html,/Weekly task report/);assert.match(html,/Garden Staff/);assert.match(html,/Other Staff/);assert.match(html,/data-action="report-print"/);
  assert.match(page('Admin')("reportKind='Monthly';reportsPage()"),/Monthly task report/);
  assert.doesNotMatch(page('Staff')('shell.toString().includes("isAdmin()?[[")?"":"reports"'),/reports/);
});

test('pagination controls appear on large task lists and staff get completion hints on non-today tasks',()=>{
  const render=page('Admin');
  render("state.tasks=Array.from({length:20},(_,i)=>({task_id:i+1,plot_id:1,plot_code:'OP-01',zone:'Outdoor',task_type:'Manual watering',assigned_staff_id:2,assigned_staff:'Garden Staff',status:'Pending',scheduled_date:'2026-10-23',scheduled_time:'08:00'}))");
  const p1=render('tasksPage()');
  assert.match(p1,/Page 1 of 2 \(20 records\)/);assert.equal((p1.match(/class="task-item"/g)||[]).length,15);
  const p2=render('taskPage=2;tasksPage()');
  assert.match(p2,/Page 2 of 2/);assert.equal((p2.match(/class="task-item"/g)||[]).length,5);
  assert.doesNotMatch(render('reportsPage()'),/report-chart/);
  const staff=page('Staff');
  assert.match(staff('taskDetails(state.tasks[0])'),/Overdue tasks can no longer be completed/);
  assert.match(staff("state.tasks[0].scheduled_date='2026-10-25';taskDetails(state.tasks[0])"),/you can mark it complete on that day/);
});

test('crop edit, direct plot crop actions, backup/restore controls, and SDG alignment are rendered appropriately',()=>{
  const admin=page('Admin'),staff=page('Staff');
  assert.match(admin('inventoryPage()'),/data-action="edit-plant"/);
  assert.doesNotMatch(staff('inventoryPage()'),/data-action="edit-plant"/);
  assert.match(admin('staffPage()'),/href="\/api\/backup"/);assert.match(admin('staffPage()'),/data-action="restore-backup"/);
  assert.match(admin("let html='';document.querySelector=()=>({set innerHTML(v){html=v}});renderLanding();html"),/SDG 2.*SDG 11.*SDG 12/s);
  const overview=admin("html='';location.search='?id=1';state.plots=[{plot_id:1,plot_code:'OP-01',zone:'Outdoor',occupancy_status:'Vacant'}];state.nutrients=[];document.querySelector=s=>s==='#plot-inspector'?{set hidden(v){},set innerHTML(v){html=v}}:null;renderPlotInspector();html");
  assert.match(overview,/Plant a crop/);
  const staffOverview=staff("let html='';location.search='?id=1';state.plots=[{plot_id:1,plot_code:'OP-01',zone:'Outdoor',occupancy_status:'Vacant'}];state.nutrients=[];document.querySelector=s=>s==='#plot-inspector'?{set hidden(v){},set innerHTML(v){html=v}}:null;renderPlotInspector();html");
  assert.doesNotMatch(staffOverview,/Plant a crop/);
  assert.match(admin("state.messages=[{message_id:1,full_name:'Garden Staff',plot_code:'GH-01',task_type:'Manual watering',message:'Valve leaking',created_at:'2026-10-23T01:00:00.000Z',read_at:null}];dashboard()"),/Needs your review.*Valve leaking.*Mark read/s);
  assert.doesNotMatch(staff("state.messages=[{message_id:1,full_name:'Garden Staff',plot_code:'GH-01',task_type:'Manual watering',message:'Valve leaking',created_at:'2026-10-23T01:00:00.000Z',read_at:null}];dashboard()"),/Needs your review/);
  assert.doesNotMatch(admin('shell.toString()'),/id="search"/);
  for(const role of [admin,staff]) {
    const houseCard=role("let h='';location.search='?id=30';state.plots=[{plot_id:30,plot_code:'GH-02',zone:'Greenhouse',map_slot:27},{plot_id:31,plot_code:'GH-02 / Bed 1',zone:'Greenhouse',parent_plot_id:30,occupancy_status:'Occupied'}];state.cycles=[{cycle_id:1,current_plot_id:31,crop_name:'Ginger'}];state.nutrients=[];document.querySelector=s=>s==='#plot-inspector'?{set hidden(v){},set innerHTML(v){h=v}}:null;renderPlotInspector();h");
    assert.match(houseCard,/View interior/);assert.match(houseCard,/plot-info\.html\?greenhouse=30/);assert.match(houseCard,/Ginger/);
  }
});

test('map panning lets touch scroll natively, supports desktop mouse drag, and scales via --map-zoom',()=>{
  const render=page('Staff');
  const result=render(`
    let captures=0, scrolledTo=null;
    const listeners={}, classes=new Set(), props={};
    const svg={
      clientWidth:640, clientHeight:448, viewBox:{baseVal:{width:1000,height:700}},
      style:{setProperty(k,v){props[k]=v},removeProperty(k){delete props[k]}},
      addEventListener(){}
    };
    const viewport={
      clientWidth:360, clientHeight:448, scrollLeft:100, scrollTop:80,
      addEventListener(e,fn){listeners[e]=fn},
      scrollTo(opts){scrolledTo=opts},
      setPointerCapture(){captures++}, hasPointerCapture(){return true}, releasePointerCapture(){},
      classList:{add(c){classes.add(c)},remove(c){classes.delete(c)}}
    };
    const map={classList:{toggle(){}}};
    document.querySelector=s=>s==='.map-svg'?svg:s==='.map-viewport'?viewport:s==='.garden-map'?map:null;
    document.querySelectorAll=()=>[];
    matchMedia=()=>({matches:true});
    mountGardenMap();
    const target={closest(){return null}};
    // Touch drag is ignored by JS so the browser compositor scrolls .map-viewport natively.
    listeners.pointerdown({pointerType:'touch',button:0,pointerId:1,clientX:10,clientY:10,target});
    listeners.pointermove({pointerId:1,clientX:60,clientY:40});
    listeners.pointerup({type:'pointerup',pointerId:1});
    const afterTouch={left:viewport.scrollLeft,top:viewport.scrollTop,captures};
    // Desktop mouse drag scrolls .map-viewport directly.
    listeners.pointerdown({pointerType:'mouse',button:0,pointerId:2,clientX:50,clientY:50,target});
    listeners.pointermove({pointerId:2,clientX:20,clientY:10});
    listeners.pointerup({type:'pointerup',pointerId:2});
    JSON.stringify({afterTouch,afterMouse:{left:viewport.scrollLeft,top:viewport.scrollTop,captures},zoomProp:props['--map-zoom'],scrolledTo,panningAfter:classes.has('panning')})
  `);
  assert.deepEqual(JSON.parse(result),{
    afterTouch:{left:100,top:80,captures:0},
    afterMouse:{left:130,top:120,captures:1},
    zoomProp:'1',scrolledTo:{left:0,top:0,behavior:'smooth'},panningAfter:false
  });
});

test('staff dashboard and task list put due today on top and upcoming at the bottom',()=>{
  const render=page('Staff');
  render(`state.today='2026-11-30';state.tasks=[
    {task_id:1,plot_id:1,plot_code:'UPCOMING',zone:'Greenhouse',task_type:'Manual watering',assigned_staff_id:2,assigned_staff:'Garden Staff',status:'Pending',scheduled_date:'2026-12-01',scheduled_time:'08:00'},
    {task_id:2,plot_id:2,plot_code:'TODAY-PM',zone:'Greenhouse',task_type:'Fertilizer application',assigned_staff_id:2,assigned_staff:'Garden Staff',status:'Pending',scheduled_date:'2026-11-30',scheduled_time:'20:00'},
    {task_id:3,plot_id:3,plot_code:'TODAY-AM',zone:'Outdoor',task_type:'Fertilizer application',assigned_staff_id:2,assigned_staff:'Garden Staff',status:'Pending',scheduled_date:'2026-11-30',scheduled_time:'08:00'}
  ]`);
  assert.match(render('dashboard()'),/TODAY-AM.*TODAY-PM.*UPCOMING/s);
  assert.match(render('tasksPage()'),/TODAY-AM.*TODAY-PM.*UPCOMING/s);
});

test('time picker uses grouped 30-minute select options and keeps custom times',()=>{
  const render=page('Admin');
  const html=render("timeOptions('08:15')");
  assert.match(html,/<optgroup label="Morning">.*<option value="08:00" >8:00 AM<\/option><option value="08:15" selected>8:15 AM<\/option><option value="08:30" >8:30 AM<\/option>/s);
  assert.match(html,/<optgroup label="Morning">.*<optgroup label="Afternoon">.*<optgroup label="Evening">.*<optgroup label="Late night">/s);
  const modalHtml=render("let fields='';modal=(t,d,f)=>{fields=f};document.querySelector=()=>({value:'Manual watering',innerHTML:'',textContent:'',addEventListener(){}});openForm('new-task');fields");
  assert.match(modalHtml,/<select id="f-scheduled_time" name="scheduled_time" required>/);
  assert.doesNotMatch(modalHtml,/type="time"/);
});

test('admins can reply to staff messages and staff see replies in tasks and notifications',()=>{
  const msg={message_id:7,task_id:1,full_name:'Garden Staff',plot_code:'GH-01',task_type:'Manual watering',message:'Valve leaking',created_at:'2026-10-23T01:00:00.000Z',read_at:null,admin_reply:null,replied_at:null,replied_by_name:null,reply_read_at:null};
  const admin=page('Admin');
  const inbox=admin(`state.messages=[${JSON.stringify(msg)}];dashboard()`);
  assert.match(inbox,/data-action="reply-message" data-id="7".*data-action="read-message" data-id="7"/s);
  const replied={...msg,read_at:'2026-10-23T02:00:00.000Z',admin_reply:'Shut off line B',replied_at:'2026-10-23T02:00:00.000Z',replied_by_name:'CUAI Admin'};
  const staff=page('Staff');
  const detail=staff(`state.messages=[${JSON.stringify(replied)}];taskDetails(state.tasks[0])`);
  assert.match(detail,/Valve leaking.*Reply from CUAI Admin.*Shut off line B/s);
  const notif=staff(`let html='';document.querySelector=s=>s==='#modal'?{open:true,set innerHTML(v){html=v},showModal(){}}:null;localStorage={getItem(){return '[]'},setItem(){}};state.messages=[${JSON.stringify(replied)}];notifications();html`);
  assert.match(notif,/Admin replies.*Shut off line B.*data-action="read-reply" data-id="7"/s);
});

test('edit map exposes Add path and clickable path removal outside greenhouses',()=>{
  const render=page('Admin');
  render(`state.plots=[{plot_id:1,plot_code:'GH-01',zone:'Greenhouse',map_slot:26,occupancy_status:'Vacant'}];state.paths=[{path_id:9,x1:20,y1:145,x2:730,y2:145}]`);
  const normal=render('plotsPage()');
  assert.doesNotMatch(normal,/data-action="new-path"|map-path-hit/);
  const edit=render('editingMap=true;plotsPage()');
  assert.match(edit,/data-action="new-path"/);
  assert.match(edit,/class="map-path-hit " data-path-id="9"/);
  const inside=render("location.search='?greenhouse=1';plotsPage()");
  assert.doesNotMatch(inside,/data-action="new-path"|map-path-hit/);
});
