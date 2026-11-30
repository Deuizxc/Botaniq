import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createApp, seedDemo } from '../backend.js';
import { testDatabase } from './database.js';

async function fixture(t) {
  const db=await testDatabase(),password=await seedDemo(db,'2026-10-19');
  const server=createApp(db,{today:()=> '2026-10-19'});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();server.close();await db.close();});
  const base=`http://127.0.0.1:${server.address().port}`;
  async function request(path,body,cookie='',headers={}) {
    const response=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),Cookie:cookie,...headers},body:body===undefined?undefined:JSON.stringify(body)});
    return {status:response.status,body:response.headers.get('Content-Type')?.includes('application/json')?await response.json():await response.text(),cookie:response.headers.get('Set-Cookie')?.split(';')[0],headers:response.headers};
  }
  async function login(email='admin@gmail.com') {const response=await request('/api/login',{email,password});assert.equal(response.status,200);return response.cookie;}
  return {db,request,login,password};
}
test('profiles validate security changes and removal preserves history without access',async t=>{
  const {db,request,login}=await fixture(t),admin=await login(),staff=await login('heavenashley@gmail.com');
  const profile={full_name:'Heaven De Paz',email:'heavenashley@gmail.com'};
  assert.equal((await request('/api/profile',profile,staff)).status,200);
  assert.equal((await request('/api/profile',{...profile,email:'new@example.com'},staff)).status,400);
  assert.equal((await request('/api/profile',{...profile,password:'1234567',current_password:'123'},staff)).status,400);
  const changed=await request('/api/profile',{...profile,password:'newpass8',current_password:'123'},staff);
  assert.equal(changed.status,200);assert.equal(changed.body.signed_out,true);
  assert.equal((await request('/api/state',undefined,staff)).status,401);
  const next=await request('/api/login',{email:profile.email,password:'newpass8'});
  assert.equal(next.status,200);
  assert.equal((await request('/api/remove-user',{user_id:3},next.cookie)).status,403);
  assert.equal((await request('/api/users',{full_name:'Eight Character',email:'eight@example.com',role:'Staff',password:'12345678'},admin)).status,200);
  assert.equal((await request('/api/users',{full_name:'Short Password',email:'short@example.com',role:'Staff',password:'1234567'},admin)).status,400);
  assert.equal((await request('/api/remove-user',{user_id:2},admin)).status,200);
  assert.equal((await request('/api/state',undefined,next.cookie)).status,401);
  assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM crop_cycles')).n,7);
  assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM nutrient_logs')).n,1);
  assert.equal((await db.get('SELECT assigned_staff_id FROM maintenance_tasks WHERE task_id=1')).assigned_staff_id,null);
  assert.ok(!(await request('/api/state',undefined,admin)).body.users.some(u=>u.user_id===2));
  assert.equal((await request('/api/remove-user',{user_id:2},admin)).status,404);
});
test('authenticated state, role boundaries, and static files protect database records',async t=>{
  const {request,login}=await fixture(t);
  assert.equal((await request('/api/state')).status,401);
  const staff=await login('heavenashley@gmail.com'),state=await request('/api/state',undefined,staff);
  assert.equal(state.status,200);assert.ok(state.body.cycles.some(c=>c.cycle_id===7));
  assert.equal(state.body.users[0].email,undefined);
  assert.ok(state.body.users.every(u=>!('password_hash' in u)));
  assert.equal((await request('/api/plots',{plot_code:'OP-99',zone:'Outdoor'},staff)).status,403);
  for(const path of ['/data/botaniq.sqlite','/schema.sql','/server.js','/.git/config']) assert.equal((await request(path)).status,404);
  for(const path of ['/','/login.html','/edit-plot.html','/staff-dashboard.html','/reports.html','/css/style.css','/js/script.js','/js/garden.js','/img/testinglang.png','/img/qcu.png','/img/login_bg.png','/img/qculogo.png','/img/Logo.png','/img/landing_botaniq.png','/img/landing_welcomemsg.png','/img/mainpage_bg.png']) assert.equal((await request(path)).status,200);
});
test('staff messages stay private between staff and admins, and admins can reply',async t=>{
  const {request,login}=await fixture(t),admin=await login(),staff=await login('heavenashley@gmail.com'),other=await login('andreifurton@gmail.com');
  assert.equal((await request('/api/task-message',{task_id:3,message:'Not my task'},staff)).status,403);
  assert.equal((await request('/api/task-message',{task_id:1,message:'   '},staff)).status,400);
  assert.equal((await request('/api/task-message',{task_id:1,message:'The hose needs repair.'},staff)).status,200);
  assert.deepEqual((await request('/api/state',undefined,other)).body.messages,[]);
  const own=(await request('/api/state',undefined,staff)).body.messages;
  assert.equal(own.length,1);assert.equal(own[0].message,'The hose needs repair.');
  const messages=(await request('/api/state',undefined,admin)).body.messages;
  assert.equal(messages.length,1);assert.equal(messages[0].message,'The hose needs repair.');
  assert.equal((await request('/api/read-message',{message_id:messages[0].message_id},other)).status,403);
  assert.equal((await request('/api/reply-message',{message_id:messages[0].message_id,reply:'Nope'},staff)).status,403);
  assert.equal((await request('/api/reply-message',{message_id:messages[0].message_id,reply:'   '},admin)).status,400);
  assert.equal((await request('/api/reply-message',{message_id:messages[0].message_id,reply:'Shut off valve B, maintenance is on the way.'},admin)).status,200);
  const afterAdmin=(await request('/api/state',undefined,admin)).body.messages[0];
  assert.ok(afterAdmin.read_at);assert.equal(afterAdmin.admin_reply,'Shut off valve B, maintenance is on the way.');
  const afterStaff=(await request('/api/state',undefined,staff)).body.messages[0];
  assert.equal(afterStaff.admin_reply,'Shut off valve B, maintenance is on the way.');assert.equal(afterStaff.reply_read_at,null);
  assert.deepEqual((await request('/api/state',undefined,other)).body.messages,[]);
  assert.equal((await request('/api/read-reply',{message_id:messages[0].message_id},other)).status,404);
  assert.equal((await request('/api/read-reply',{message_id:messages[0].message_id},staff)).status,200);
  assert.ok((await request('/api/state',undefined,staff)).body.messages[0].reply_read_at);
});
test('fertilizer task completion records its application atomically once',async t=>{
  const {db,request,login}=await fixture(t),admin=await login(),staff=await login('heavenashley@gmail.com'),other=await login('andreifurton@gmail.com');
  assert.equal((await request('/api/tasks',{plot_id:1,task_type:'Fertilizer application',scheduled_date:'2026-10-19',scheduled_time:'08:00',assigned_staff_id:2},admin)).status,200);
  const task=(await db.get('SELECT MAX(task_id) AS id FROM maintenance_tasks')).id;
  assert.equal((await request('/api/complete',{task_id:task,product:'Compost'},other)).status,403);
  assert.equal((await request('/api/complete',{task_id:task},staff)).status,400);
  assert.equal((await db.get(`SELECT status FROM maintenance_tasks WHERE task_id=${task}`)).status,'Pending');
  assert.equal((await request('/api/complete',{task_id:task,product:'Compost',notes:'Around roots'},staff)).status,200);
  assert.equal((await request('/api/complete',{task_id:task,product:'Compost'},staff)).status,409);
  const application=await db.get(`SELECT * FROM nutrient_logs WHERE task_id=${task}`);
  assert.equal(application.product,'Compost');assert.equal(application.nutrient_type,'Fertilizer');assert.equal(application.staff_id,2);assert.ok(application.applied_at);
});
test('42-day harvest boundary has no gap and never removes permanent history',async t=>{
  const {db,request,login}=await fixture(t),admin=await login();
  await db.query("UPDATE crop_cycles SET harvest_date='2026-09-07' WHERE cycle_id=7");
  let result=await request('/api/state',undefined,admin);
  assert.equal(result.body.cutoff,'2026-09-07');
  assert.ok(result.body.cycles.some(c=>c.cycle_id===7));
  await db.query("UPDATE crop_cycles SET harvest_date='2026-09-06' WHERE cycle_id=7");
  result=await request('/api/state',undefined,admin);
  assert.ok(result.body.cycles.some(c=>c.cycle_id===7));assert.equal(result.body.archive,undefined);
  assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM crop_cycles')).n,7);
  assert.equal((await request('/api/harvest',{cycle_id:7,harvest_date:'2026-10-19'},admin)).status,404);
});
test('transplant is atomic and preserves identity, origin and planting date',async t=>{
  const {db,request,login}=await fixture(t),admin=await login();
  const before=(await db.get('SELECT * FROM crop_cycles WHERE cycle_id=4'));
  assert.equal((await request('/api/transplant',{cycle_id:4,target_plot_id:1},admin)).status,400);
  assert.deepEqual((await db.get('SELECT * FROM crop_cycles WHERE cycle_id=4')),before);
  assert.equal((await request('/api/transplant',{cycle_id:4,target_plot_id:2},admin)).status,200);
  const after=(await db.get('SELECT * FROM crop_cycles WHERE cycle_id=4'));
  assert.equal(after.origin_plot_id,7);assert.equal(after.planted_date,before.planted_date);assert.equal(after.current_plot_id,2);assert.equal(after.transplanted_date,'2026-10-19');
  assert.equal((await db.get('SELECT occupancy_status AS s FROM plots WHERE plot_id=7')).s,'Vacant');
  assert.equal((await db.get('SELECT occupancy_status AS s FROM plots WHERE plot_id=2')).s,'Occupied');
  assert.equal((await request('/api/transplant',{cycle_id:4,target_plot_id:6},admin)).status,400);
});
test('staff takeover requires a reason, transfers the pending task, and raises an admin flag',async t=>{
  const {db,request,login}=await fixture(t),staff=await login('heavenashley@gmail.com');
  const admin=await login();
  const before=(await request('/api/state',undefined,staff)).body;
  assert.ok(before.tasks.every(t=>t.assigned_staff_id===2));
  assert.equal((await request('/api/request-cover',{task_id:3},staff)).status,403);
  assert.equal((await request('/api/request-cover',{task_id:3},admin)).status,200);
  const [invite]=(await request('/api/state',undefined,staff)).body.invites;
  const claim={task_id:3,invite_id:invite.invite_id,takeover_reason:'Brent is absent.'};
  assert.equal(invite.is_read,false);
  assert.equal((await request('/api/read-invite',claim,staff)).status,200);
  assert.equal((await request('/api/state',undefined,staff)).body.invites[0].is_read,true);
  assert.equal((await request('/api/takeover',{...claim,takeover_reason:' '},staff)).status,400);
  assert.equal((await request('/api/complete',{task_id:3},staff)).status,403);
  assert.equal((await request('/api/takeover',claim,staff)).status,200);
  const after=(await request('/api/state',undefined,staff)).body;
  assert.deepEqual(after.invites,[]);
  const task=after.tasks.find(t=>t.task_id===3);
  assert.equal(task.covered_for_id,3);assert.equal(task.assigned_staff_id,2);assert.equal(task.is_flagged_for_admin,1);
  assert.equal(task.status,'Pending');assert.equal(task.completed_at,null);
  assert.equal((await request('/api/complete',{task_id:3},staff)).status,200);
  assert.equal((await request('/api/review',{task_id:3},staff)).status,403);
  assert.equal((await request('/api/review',{task_id:3},admin)).status,200);
  const reviewed=(await db.get('SELECT * FROM maintenance_tasks WHERE task_id=3'));
  assert.equal(reviewed.takeover_reason,'Brent is absent.');assert.ok(reviewed.reviewed_at);assert.equal(reviewed.is_flagged_for_admin,0);
});
test('admin reassignment cancels outstanding requests and switches private queues',async t=>{
  const {request,login}=await fixture(t),admin=await login(),owner=await login('andreifurton@gmail.com'),helper=await login('heavenashley@gmail.com');
  assert.equal((await request('/api/request-cover',{task_id:3},owner)).status,200);
  const invite=(await request('/api/state',undefined,helper)).body.invites[0];
  assert.equal((await request('/api/task-assignment',{task_id:3,assigned_staff_id:4},admin)).status,200);
  assert.equal((await request('/api/takeover',{task_id:3,invite_id:invite.invite_id,takeover_reason:'Available'},helper)).status,409);
  assert.deepEqual((await request('/api/state',undefined,helper)).body.invites,[]);
  assert.ok(!(await request('/api/state',undefined,owner)).body.tasks.some(t=>t.task_id===3));
  const recipient=await login('johntayag@gmail.com');
  assert.equal((await request('/api/state',undefined,recipient)).body.tasks.find(t=>t.task_id===3).status,'Pending');
});
test('weather adjustments retain a schedule audit and cannot change unrelated staff tasks',async t=>{
  const {db,request,login}=await fixture(t),staff=await login('heavenashley@gmail.com');
  assert.equal((await request('/api/adjust',{task_id:3,action:'Skip',reason:'Rain'},staff)).status,403);
  assert.equal((await request('/api/adjust',{task_id:1,action:'Skip',reason:''},staff)).status,400);
  assert.equal((await request('/api/adjust',{task_id:1,action:'Reschedule',scheduled_date:'2026-10-20',scheduled_time:'09:00',reason:'Heavy rain'},staff)).status,200);
  const adjustment=(await db.get('SELECT * FROM task_adjustments'));assert.equal(adjustment.previous_schedule,'2026-10-19 08:00');assert.equal(adjustment.new_schedule,'2026-10-20 09:00');
  assert.equal((await request('/api/complete',{task_id:1},staff)).status,400);
  assert.equal((await request('/api/adjust',{task_id:2,action:'Skip',reason:'Watering not needed after inspection'},staff)).status,200);
  assert.equal((await db.get('SELECT status FROM maintenance_tasks WHERE task_id=2')).status,'Skipped');
});
test('harvest, replacement, assignment and date validation preserve history',async t=>{
  const {db,request,login}=await fixture(t),admin=await login();
  assert.equal((await request('/api/harvest',{cycle_id:1,harvest_date:'2026-02-30'},admin)).status,400);
  assert.equal((await request('/api/harvest',{cycle_id:1,harvest_date:'2026-10-20'},admin)).status,400);
  assert.equal((await request('/api/harvest',{cycle_id:1,harvest_date:'2026-10-19'},admin)).status,200);
  assert.equal((await request('/api/cycles',{plot_id:1,plant_id:4,planted_date:'2026-10-19',assigned_staff_id:3},admin)).status,400);
  assert.equal((await request('/api/cycles',{plot_id:1,plant_id:4,planting_stage:'Seedling',planted_date:'2026-10-19',assigned_staff_id:3},admin)).status,200);
  assert.equal((await request('/api/state',undefined,admin)).body.cycles.find(c=>c.cycle_id===8).planting_stage,'Seedling');
  assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM crop_cycles WHERE current_plot_id=1')).n,2);
  assert.equal((await request('/api/cycles',{plot_id:1,plant_id:4,planting_stage:'Seedling',planted_date:'2026-10-19',assigned_staff_id:3},admin)).status,400);
  assert.equal((await request('/api/cycle-assignment',{cycle_id:8,assigned_staff_id:''},admin)).status,200);
  assert.equal((await db.get('SELECT assigned_staff_id FROM crop_cycles WHERE cycle_id=8')).assigned_staff_id,null);
});
test('admin can remove a live crop and delete only never-planted crops',async t=>{
  const {db,request,login}=await fixture(t),admin=await login(),staff=await login('heavenashley@gmail.com');
  assert.equal((await request('/api/remove-crop',{cycle_id:1},staff)).status,403);
  assert.equal((await request('/api/remove-crop',{cycle_id:1},admin)).status,200);
  assert.equal((await db.get('SELECT cycle_status FROM crop_cycles WHERE cycle_id=1')).cycle_status,'Removed');
  assert.equal((await db.get('SELECT occupancy_status FROM plots WHERE plot_id=1')).occupancy_status,'Vacant');
  assert.equal((await request('/api/remove-crop',{cycle_id:1},admin)).status,409);
  assert.equal((await request('/api/plants',{crop_name:'Never planted'},admin)).status,200);
  const fresh=(await db.get("SELECT plant_id FROM plants WHERE crop_name='Never planted'")).plant_id;
  assert.equal((await request('/api/remove-plant',{plant_id:fresh},staff)).status,403);
  assert.equal((await request('/api/remove-plant',{plant_id:fresh},admin)).status,200);
  assert.equal((await request('/api/remove-plant',{plant_id:(await db.get('SELECT plant_id FROM crop_cycles WHERE cycle_id=1')).plant_id},admin)).status,409);
});
test('admin can delete only open tasks',async t=>{
  const {db,request,login}=await fixture(t),admin=await login(),staff=await login('heavenashley@gmail.com');
  const open=(await db.get("SELECT task_id FROM maintenance_tasks WHERE status='Pending'")).task_id;
  assert.equal((await request('/api/remove-task',{task_id:open},staff)).status,403);
  assert.equal((await request('/api/remove-task',{task_id:open},admin)).status,200);
  assert.equal((await request('/api/remove-task',{task_id:open},admin)).status,409);
  const done=await db.get("SELECT task_id FROM maintenance_tasks WHERE status<>'Pending'");
  if(done) assert.equal((await request('/api/remove-task',{task_id:done.task_id},admin)).status,409);
});
test('account management, password changes and session revocation are enforced',async t=>{
  const {request,login,password}=await fixture(t),admin=await login(),staff=await login('heavenashley@gmail.com');
  assert.equal((await request('/api/remove-user',{user_id:1},admin)).status,400);
  assert.equal((await request('/api/remove-user',{user_id:2},admin)).status,200);
  assert.equal((await request('/api/state',undefined,staff)).status,401);
  assert.equal((await request('/api/login',{email:'heavenashley@gmail.com',password})).status,401);
  assert.equal((await request('/api/users',{full_name:'Test Staff',email:'test@example.com',role:'Staff',password:'a strong new password '},admin)).status,200);
  const signIn=await request('/api/login',{email:'test@example.com',password:'a strong new password '});assert.equal(signIn.status,200);
  assert.match(signIn.headers.get('Set-Cookie'),/HttpOnly/);assert.match(signIn.headers.get('Set-Cookie'),/SameSite=Strict/);
  assert.equal((await request('/api/password',{current_password:'a strong new password ',password:'another strong password'},signIn.cookie)).status,200);
  assert.equal((await request('/api/state',undefined,signIn.cookie)).status,401);
});
test('catalog, scheduling and nutrient logs validate trust boundaries',async t=>{
  const {db,request,login}=await fixture(t),admin=await login(),staff=await login('heavenashley@gmail.com');
  assert.equal((await request('/api/plants',{crop_name:'Eggplant',variety:'Long purple',notes:'Transplant when ready.'},admin)).status,200);
  assert.equal((await request('/api/plants',{crop_name:'Eggplant',variety:'Round'},admin)).status,200);
  assert.equal((await request('/api/plants',{crop_name:' eggplant ',variety:' LONG PURPLE '},admin)).status,409);
  assert.equal((await request('/api/plants',{crop_name:'Eggplant'},admin)).status,200);
  assert.equal((await request('/api/plants',{crop_name:'Eggplant',variety:'  '},admin)).status,409);
  assert.equal((await request('/api/plots',{plot_code:'OP-05',zone:'Outdoor'},admin)).status,200);
  assert.equal((await request('/api/tasks',{plot_id:9,task_type:'Manual watering',scheduled_date:'2026-10-19',scheduled_time:'25:00',assigned_staff_id:2},admin)).status,400);
  assert.equal((await request('/api/tasks',{plot_id:9,task_type:'Manual watering',scheduled_date:'2026-10-19',scheduled_time:'16:00',assigned_staff_id:2},admin)).status,200);
  assert.equal((await request('/api/task-assignment',{task_id:7,assigned_staff_id:''},admin)).status,200);
  assert.equal((await db.get('SELECT assigned_staff_id FROM maintenance_tasks WHERE task_id=7')).assigned_staff_id,null);
  assert.equal((await request('/api/nutrients',{plot_id:1,application_date:'2026-10-19',nutrient_type:'Pesticide',product:'Not allowed'},staff)).status,400);
  assert.equal((await request('/api/nutrients',{plot_id:1,application_date:'2026-10-19',nutrient_type:'Fertilizer',product:'Compost'},staff)).status,200);
  assert.equal((await request('/api/plots',{plot_code:'HACK',zone:'Outdoor'},admin,{Origin:'https://other.example'})).status,403);
  assert.equal((await request('/api/harvest',{cycle_id:'invalid',harvest_date:'2026-10-19'},admin)).status,400);
});
test('competing transplants cannot double-book a plot',async t=>{
  const {db,request,login}=await fixture(t),admin=await login();
  const responses=await Promise.all([4,5].map(cycle_id=>request('/api/transplant',{cycle_id,target_plot_id:2},admin)));
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,400]);
  assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM crop_cycles WHERE current_plot_id=2 AND harvest_date IS NULL')).n,1);
  assert.equal((await db.get("SELECT COUNT(*)::int AS n FROM plots WHERE zone='Nursery' AND occupancy_status='Occupied'")).n,1);
});
test('repeated bad logins are rate-limited',async t=>{
  const {request,password,db}=await fixture(t);
  for(let i=0;i<2;i++) assert.equal((await request('/api/login',{email:'unknown@example.com',password:'incorrect'})).status,401);
  assert.equal((await request('/api/login',{email:'unknown@example.com',password:'incorrect'})).status,429);
  assert.equal((await request('/api/login',{email:'admin@gmail.com',password})).status,429);
  await db.query('UPDATE login_failures SET expires_at=0');
  assert.equal((await request('/api/login',{email:'admin@gmail.com',password})).status,200);
});

test('garden migration preserves existing plots and creates 27 unique map positions once',async t=>{
  const {db,request,login}=await fixture(t),admin=await login();
  const state=(await request('/api/state',undefined,admin)).body;
  const spaces=state.plots.filter(p=>!p.parent_plot_id);
  assert.equal(spaces.length,27);
  assert.deepEqual(spaces.map(p=>p.map_slot).sort((a,b)=>a-b),Array.from({length:27},(_,i)=>i+1));
  const bed=state.plots.find(p=>p.plot_id===1);
  assert.equal(bed.plot_code,'GH-01 / Bed 1');
  assert.equal(spaces.find(p=>p.plot_id===bed.parent_plot_id).plot_code,'GH-01');
  assert.equal(state.user.full_name,'CUAI Admin');
  assert.equal(state.cycles.find(c=>c.cycle_id===1).current_plot_id,1);
  const {seedDemo:restart}=await import('../backend.js?restart=map');
  await restart(db);
  assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM plots')).n,state.plots.length);
  assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM crop_cycles')).n,7);
});

test('greenhouses contain independently planted, editable beds and open spaces cannot grow crops',async t=>{
  const {db,request,login}=await fixture(t),admin=await login(),staff=await login('heavenashley@gmail.com');
  assert.equal((await request('/api/plots',{plot_code:'HOUSE',zone:'Greenhouse',bounds:[5,5,40,30]},admin)).status,200);
  const house=await db.get("SELECT * FROM plots WHERE plot_code='HOUSE'");
  const newBed={plot_code:'BED-A',zone:'Greenhouse',parent_plot_id:house.plot_id,bounds:[8,8,30,20]};
  assert.equal((await request('/api/plots',newBed,staff)).status,403);
  assert.equal((await request('/api/plots',{...newBed,parent_plot_id:0},admin)).status,400);
  assert.equal((await request('/api/plots',{...newBed,parent_plot_id:3},admin)).status,400);
  assert.equal((await request('/api/plots',{...newBed,bounds:[8,90,30,20]},admin)).status,400);
  assert.equal((await request('/api/plots',newBed,admin)).status,200);
  assert.equal((await request('/api/plots',{...newBed,plot_code:'BED-B',bounds:[50,8,30,20]},admin)).status,200);
  const beds=(await db.query('SELECT * FROM plots WHERE parent_plot_id=$1 ORDER BY plot_id',[house.plot_id])).rows;
  assert.equal(beds.length,2);assert.ok(beds.every(p=>p.map_slot===null));
  const plant={plant_id:1,plot_id:house.plot_id,planting_stage:'Seedling',planted_date:'2026-10-19',assigned_staff_id:2};
  assert.equal((await request('/api/cycles',plant,admin)).status,400);
  for(const [i,bed] of beds.entries())assert.equal((await request('/api/cycles',{...plant,plot_id:bed.plot_id,plant_id:i+1},admin)).status,200);
  const layout={plot_id:beds[0].plot_id,bounds:[5,5,45,30],revision:0,map_edit:true};
  assert.equal((await request('/api/plot-layout',layout,staff)).status,403);
  assert.equal((await request('/api/plot-layout',{...layout,bounds:[5,95,40,30]},admin)).status,400);
  assert.equal((await request('/api/plot-layout',layout,admin)).status,200);
  assert.equal((await request('/api/plot-layout',layout,admin)).status,409);
  assert.equal((await request('/api/remove-plot',{plot_id:house.plot_id,revision:0,map_edit:true},admin)).status,409);
  assert.equal((await request('/api/plots',{plot_code:'SPACE',zone:'Open space'},admin)).status,200);
  const space=await db.get("SELECT * FROM plots WHERE plot_code='SPACE'");
  assert.equal((await request('/api/cycles',{...plant,plot_id:space.plot_id},admin)).status,400);
  assert.equal((await request('/api/transplant',{cycle_id:4,target_plot_id:space.plot_id},admin)).status,400);
  const care={plot_id:space.plot_id,task_type:'Manual watering',scheduled_date:'2026-10-19',scheduled_time:'08:00',assigned_staff_id:2};
  assert.equal((await request('/api/tasks',care,admin)).status,400);
  assert.equal((await request('/api/tasks',{...care,task_type:'General maintenance'},admin)).status,200);
});

test('harvest tasks close only their original live crop atomically',async t=>{
  const {db,request,login}=await fixture(t),admin=await login(),staff=await login('heavenashley@gmail.com'),other=await login('andreifurton@gmail.com');
  const task={plot_id:1,task_type:'Harvest',scheduled_date:'2026-10-19',scheduled_time:'09:00',assigned_staff_id:2};
  assert.equal((await request('/api/tasks',{...task,plot_id:2},admin)).status,400);
  assert.equal((await request('/api/tasks',{...task,scheduled_date:'2026-10-18'},admin)).status,400);
  assert.equal((await request('/api/tasks',task,admin)).status,200);
  const harvest=await db.get("SELECT * FROM maintenance_tasks WHERE task_type='Harvest'");
  assert.equal(harvest.cycle_id,1);
  assert.equal((await request('/api/complete',{task_id:harvest.task_id},other)).status,403);
  assert.equal((await request('/api/complete',{task_id:harvest.task_id},staff)).status,200);
  assert.equal((await request('/api/complete',{task_id:harvest.task_id},staff)).status,409);
  assert.equal((await db.get('SELECT harvest_date FROM crop_cycles WHERE cycle_id=1')).harvest_date,'2026-10-19');
  assert.equal((await db.get('SELECT occupancy_status FROM plots WHERE plot_id=1')).occupancy_status,'Harvested');
  assert.equal((await request('/api/tasks',{...task,plot_id:3},admin)).status,200);
  const stale=await db.get("SELECT * FROM maintenance_tasks WHERE task_type='Harvest' AND plot_id=3");
  await request('/api/harvest',{cycle_id:2,harvest_date:'2026-10-19'},admin);
  assert.equal((await request('/api/cycles',{plot_id:3,plant_id:1,planting_stage:'Seedling',planted_date:'2026-10-19',assigned_staff_id:2},admin)).status,200);
  assert.equal((await request('/api/complete',{task_id:stale.task_id},staff)).status,409);
  assert.equal((await db.get(`SELECT status FROM maintenance_tasks WHERE task_id=${stale.task_id}`)).status,'Pending');
  assert.ok(await db.get('SELECT cycle_id FROM crop_cycles WHERE current_plot_id=3 AND harvest_date IS NULL'));
});

test('missed tasks 7 days overdue are deleted, newer missed and done tasks stay',async t=>{
  const {db,request,login}=await fixture(t),admin=await login();
  await db.query("UPDATE maintenance_tasks SET scheduled_date='2026-10-12' WHERE task_id=1");
  await db.query("UPDATE maintenance_tasks SET scheduled_date='2026-10-13' WHERE task_id=2");
  await db.query("UPDATE maintenance_tasks SET scheduled_date='2026-10-01',status='Completed',completed_at='2026-10-01T01:00:00Z' WHERE task_id=3");
  await db.query("INSERT INTO task_messages(task_id,staff_id,message,created_at) VALUES(1,2,'Old task','2026-10-12T00:00:00Z')");
  const ids=(await request('/api/state',undefined,admin)).body.tasks.map(t=>t.task_id);
  assert.ok(!ids.includes(1),'7 days overdue is deleted');
  assert.ok(ids.includes(2)&&ids.includes(3),'6 days overdue and completed work stay');
  assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM task_messages WHERE task_id=1')).n,0);
});

test('three-day expiry marks pending work as missed and keeps it for reports',async t=>{
  const {db,request,login}=await fixture(t),admin=await login();
  await db.query("UPDATE maintenance_tasks SET scheduled_date='2026-10-16' WHERE task_id=1");
  await db.query("UPDATE maintenance_tasks SET scheduled_date='2026-10-17' WHERE task_id=2");
  await db.query("UPDATE maintenance_tasks SET scheduled_date='2026-10-15',status='Completed',completed_at='2026-10-15T01:00:00Z' WHERE task_id=3");
  await db.query("INSERT INTO task_messages(task_id,staff_id,message,created_at) VALUES(1,2,'Old task','2026-10-16T00:00:00Z')");
  await db.query("INSERT INTO task_adjustments(task_id,staff_id,reason,action,previous_schedule,created_at) VALUES(1,2,'Rain','Reschedule','2026-10-15 08:00','2026-10-16T00:00:00Z')");
  const before=await db.get('SELECT COUNT(*)::int AS n FROM crop_cycles');
  const result=await request('/api/state',undefined,admin);
  assert.equal(result.status,200);
  assert.equal(result.body.tasks.find(t=>t.task_id===1).status,'Missed');
  assert.equal(result.body.tasks.find(t=>t.task_id===2).status,'Pending');
  assert.ok(result.body.tasks.some(t=>t.task_id===3&&t.status==='Completed'));
  assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM task_messages WHERE task_id=1')).n,1);
  assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM task_adjustments WHERE task_id=1')).n,1);
  assert.deepEqual(await db.get('SELECT COUNT(*)::int AS n FROM crop_cycles'),before);
  assert.equal((await request('/api/complete',{task_id:1},admin)).status,409);
});

test('manual harvest and a staff harvest task cannot both close the same crop',async t=>{
  const {db,request,login}=await fixture(t),admin=await login(),staff=await login('heavenashley@gmail.com');
  await request('/api/tasks',{plot_id:1,task_type:'Harvest',scheduled_date:'2026-10-19',scheduled_time:'08:00',assigned_staff_id:2},admin);
  const task=await db.get("SELECT task_id FROM maintenance_tasks WHERE task_type='Harvest'");
  const results=await Promise.all([request('/api/harvest',{cycle_id:1,harvest_date:'2026-10-19'},admin),request('/api/complete',{task_id:task.task_id},staff)]);
  assert.equal(results.filter(r=>r.status===200).length,1);
  assert.ok(results.every(r=>[200,400,409].includes(r.status)));
  assert.equal((await db.get('SELECT occupancy_status FROM plots WHERE plot_id=1')).occupancy_status,'Harvested');
});

test('plot entries are admin-only, validated, persistent snapshots visible to staff',async t=>{
  const {request,login}=await fixture(t),admin=await login(),staff=await login('heavenashley@gmail.com');
  const entry={plot_id:1,cycle_id:1,description:'Bok choy growing well.',watered_at:'2026-10-18T01:00:00.000Z',harvested_at:null,fertilizer:'Compost',fertilized_at:'2026-10-17T02:00:00.000Z'};
  assert.equal((await request('/api/plot-entry',entry)).status,401);
  assert.equal((await request('/api/plot-entry',entry,staff)).status,403);
  assert.equal((await request('/api/plot-entry',{...entry,cycle_id:2},admin)).status,409);
  assert.equal((await request('/api/plot-entry',{...entry,watered_at:'2026-02-30'},admin)).status,400);
  assert.equal((await request('/api/plot-entry',{...entry,watered_at:'2999-01-01'},admin)).status,400);
  assert.equal((await request('/api/plot-entry',{...entry,fertilized_at:null},admin)).status,400);
  assert.equal((await request('/api/plot-entry',{...entry,description:' '},admin)).status,400);
  assert.equal((await request('/api/plot-entry',entry,admin)).status,200);
  assert.equal((await request('/api/plot-entry',{...entry,description:'Ready to pick.',fertilizer:null,fertilized_at:null},admin)).status,200);
  const state=(await request('/api/state',undefined,staff)).body;
  assert.equal(state.entries.length,2);
  assert.equal(state.entries[0].description,'Ready to pick.');
  assert.equal(state.entries[0].fertilizer,null);
  assert.equal(state.entries[1].description,'Bok choy growing well.');
  assert.equal(state.entries[1].fertilizer,'Compost');
  assert.ok(state.cycles.some(c=>c.harvest_date&&c.harvest_date<state.cutoff));
});

test('overdue tasks cannot be completed or taken over by either role',async t=>{
  const {db,request,login}=await fixture(t),admin=await login(),staff=await login('heavenashley@gmail.com');
  await db.query("UPDATE maintenance_tasks SET scheduled_date='2026-10-18' WHERE task_id IN (1,3)");
  for(const cookie of [admin,staff]) {
    const result=await request('/api/complete',{task_id:1},cookie);
    assert.equal(result.status,409);assert.match(result.body.error,/Overdue tasks/);
  }
  assert.equal((await request('/api/takeover',{task_id:3,takeover_reason:'Covering yesterday'},staff)).status,409);
  const tasks=(await db.query('SELECT status,completed_at FROM maintenance_tasks WHERE task_id IN (1,3)')).rows;
  assert.ok(tasks.every(task=>task.status==='Pending'&&!task.completed_at));
});

test('crop variety migration preserves existing plants and cycles',async t=>{
  const {db}=await fixture(t);
  const plants=(await db.query('SELECT * FROM plants ORDER BY plant_id')).rows;
  const cycles=(await db.query('SELECT * FROM crop_cycles ORDER BY cycle_id')).rows;
  await db.query("DROP INDEX plants_name_variety_key; ALTER TABLE plants ADD CONSTRAINT plants_crop_name_key UNIQUE(crop_name); DELETE FROM schema_migrations WHERE name='004-crop-varieties'");
  await seedDemo({...db},'2026-10-19');
  assert.deepEqual((await db.query('SELECT * FROM plants ORDER BY plant_id')).rows,plants);
  assert.deepEqual((await db.query('SELECT * FROM crop_cycles ORDER BY cycle_id')).rows,cycles);
  await db.query("INSERT INTO plants(crop_name,variety) VALUES('Garlic','Native')");
  await assert.rejects(db.query("INSERT INTO plants(crop_name,variety) VALUES('garlic',' ALLIUM SATIVUM ')") ,error=>error.code==='23505');
});


test('crop catalog migration turns old demo crops into the garden crops and keeps planted ones',async t=>{
  const {db}=await fixture(t);
  await db.query("UPDATE crop_cycles SET plant_id=2; DELETE FROM plants WHERE plant_id>2; UPDATE plants SET crop_name='Bok choy',variety='Pak choi' WHERE plant_id=1; UPDATE plants SET crop_name='Okra',variety='' WHERE plant_id=2; INSERT INTO plants(crop_name,variety) VALUES('Kangkong',''); DELETE FROM schema_migrations WHERE name='012-garden-crops'");
  await seedDemo({...db},'2026-10-19');
  const names=(await db.query('SELECT plant_id,crop_name FROM plants ORDER BY plant_id')).rows;
  assert.equal(names.find(p=>p.plant_id===1).crop_name,'Siling Labuyo');
  assert.ok(names.some(p=>p.crop_name==='Okra'),'a crop with plantings stays');
  assert.ok(!names.some(p=>p.crop_name==='Kangkong'),'an unplanted old crop leaves');
  assert.equal(names.filter(p=>p.crop_name!=='Okra').length,7);
});

test('restore migration brings back a removed MAP-05 in place',async t=>{
  const {db}=await fixture(t);
  await db.query("UPDATE plots SET removed_at='2026-11-22T00:00:00Z' WHERE plot_code='MAP-05'; DELETE FROM schema_migrations WHERE name='013-restore-map-05'");
  const before=(await db.query("SELECT map_x,map_y FROM plots WHERE plot_code='MAP-05'")).rows[0];
  await seedDemo({...db},'2026-10-19');
  const after=(await db.query("SELECT map_x,map_y,removed_at FROM plots WHERE plot_code='MAP-05'")).rows[0];
  assert.equal(after.removed_at,null);
  assert.deepEqual([after.map_x,after.map_y],[before.map_x,before.map_y]);
});

test('MAP-05 is placed midway between wherever MAP-04 and MAP-06 are',async t=>{
  const {db}=await fixture(t);
  await db.query("UPDATE plots SET map_x=60,map_y=70,map_w=20,map_h=5 WHERE plot_code='MAP-04'; UPDATE plots SET map_x=10,map_y=10,map_w=8,map_h=8 WHERE plot_code='MAP-05'; DELETE FROM schema_migrations WHERE name='014-place-map-05'");
  await seedDemo({...db},'2026-10-19');
  const p=(await db.query("SELECT map_x,map_y,map_w,map_h FROM plots WHERE plot_code='MAP-05'")).rows[0];
  assert.deepEqual([p.map_x,p.map_y,p.map_w,p.map_h],[60,(70+46.6)/2,20,5]);
});

test('admin map layout persists, rejects stale edits, and removes plots without erasing history',async t=>{
  const {db,request,login}=await fixture(t),admin=await login(),staff=await login('heavenashley@gmail.com');
  const edit={plot_id:1,revision:0,bounds:[10,20,15,10],map_edit:true};
  assert.equal((await request('/api/plot-layout',edit,staff)).status,403);
  assert.equal((await request('/api/remove-plot',edit,staff)).status,403);
  assert.equal((await request('/api/plot-layout',{...edit,map_edit:false},admin)).status,409);
  for(const bounds of [[-1,2,3,4],[99,2,3,4],[2,999,3,4],[2,3,1,4],[2,3,4],[2,3,4,'5'],[null,3,4,5]]) {
    assert.equal((await request('/api/plot-layout',{...edit,bounds},admin)).status,400);
  }
  assert.equal((await request('/api/plot-layout',edit,admin)).status,200);
  assert.equal((await request('/api/plot-layout',edit,admin)).status,409);
  const saved=(await request('/api/state',undefined,staff)).body.plots.find(p=>p.plot_id===1);
  assert.deepEqual([saved.map_x,saved.map_y,saved.map_w,saved.map_h],[10,20,15,10]);assert.equal(saved.map_revision,1);
  assert.equal((await request('/api/remove-plot',{...edit,revision:1},admin)).status,409);
  assert.equal((await request('/api/plots',{plot_code:'CUSTOM',zone:'Outdoor',bounds:[40,50,15,10]},admin)).status,200);
  const p=await db.get("SELECT * FROM plots WHERE plot_code='CUSTOM'");
  assert.equal(p.map_x,40);
  const removal={plot_id:p.plot_id,revision:0,map_edit:true};
  assert.equal((await request('/api/remove-plot',{...removal,map_edit:false},admin)).status,409);
  const task={plot_id:p.plot_id,task_type:'Manual watering',scheduled_date:'2026-10-19',scheduled_time:'08:00',assigned_staff_id:2};
  assert.equal((await request('/api/tasks',task,admin)).status,200);
  assert.equal((await request('/api/remove-plot',removal,admin)).status,409);
  await db.query("UPDATE maintenance_tasks SET status='Completed' WHERE plot_id=$1",[p.plot_id]);
  assert.equal((await request('/api/plot-entry',{plot_id:p.plot_id,cycle_id:null,description:'Keep this history',watered_at:null,harvested_at:null,fertilizer:null,fertilized_at:null},admin)).status,200);
  assert.equal((await request('/api/remove-plot',removal,admin)).status,200);
  assert.ok((await db.get(`SELECT removed_at FROM plots WHERE plot_id=${p.plot_id}`)).removed_at);
  assert.equal((await db.get(`SELECT COUNT(*)::int AS n FROM plot_entries WHERE plot_id=${p.plot_id}`)).n,1);
  assert.equal((await db.get(`SELECT COUNT(*)::int AS n FROM maintenance_tasks WHERE plot_id=${p.plot_id}`)).n,1);
  assert.equal((await request('/api/tasks',task,admin)).status,404);
  assert.equal((await request('/api/plot-layout',{...removal,revision:1,bounds:[1,2,3,4]},admin)).status,404);
  assert.equal((await request('/api/cycles',{plot_id:p.plot_id,plant_id:1,planting_stage:'Seedling',planted_date:'2026-10-19',assigned_staff_id:2},admin)).status,404);
  assert.equal((await request('/api/map-path',{x1:100,y1:200,x2:400,y2:200},staff)).status,403);
  assert.equal((await request('/api/map-path',{x1:100,y1:200,x2:105,y2:200},admin)).status,400);
  const addedPath=await request('/api/map-path',{x1:100,y1:200,x2:400,y2:200},admin);
  assert.equal(addedPath.status,200);assert.ok(addedPath.body.path_id);
  assert.equal((await request('/api/state',undefined,admin)).body.paths.some(row=>row.path_id===addedPath.body.path_id),true);
  assert.equal((await request('/api/remove-map-path',{path_id:addedPath.body.path_id},staff)).status,403);
  assert.equal((await request('/api/remove-map-path',{path_id:addedPath.body.path_id},admin)).status,200);
  assert.equal((await request('/api/state',undefined,admin)).body.paths.some(row=>row.path_id===addedPath.body.path_id),false);
});


test('plot photos require sign-in, allow only admin saves, and remain out of state payloads',async t=>{
  const {db,request,login}=await fixture(t),admin=await login(),staff=await login('heavenashley@gmail.com');
  const photo='data:image/jpeg;base64,'+readFileSync(new URL('./fixtures/plot.jpg',import.meta.url)).toString('base64');
  const entry={plot_id:2,cycle_id:null,description:'New plot photo',watered_at:null,harvested_at:null,fertilizer:null,fertilized_at:null,photo_data:photo,photo_version:0};
  assert.equal((await request('/api/plot-photo?id=2')).status,401);
  assert.equal((await request('/api/plot-photo?id=2',undefined,staff)).status,404);
  assert.equal((await request('/api/plot-entry',entry)).status,401);
  assert.equal((await request('/api/plot-entry',entry,staff)).status,403);
  for(const invalid of ['https://example.com/picture.jpg','data:image/svg+xml;base64,PHN2Zz4=','data:image/jpeg;base64,aGVsbG8=',photo+'!','data:image/jpeg;base64,'+'A'.repeat(350000)]) {
    assert.equal((await request('/api/plot-entry',{...entry,photo_data:invalid},admin)).status,400);
  }
  assert.equal((await request('/api/plot-entry',{...entry,photo_data:'A'.repeat(380000)},admin)).status,413);
  assert.equal((await request('/api/plot-entry',entry,admin)).status,200);
  const loaded=await request('/api/plot-photo?id=2',undefined,staff);
  assert.equal(loaded.status,200);assert.equal(loaded.headers.get('Content-Type'),'image/jpeg');assert.equal(loaded.headers.get('Cache-Control'),'private, no-cache');
  const saved=(await request('/api/state',undefined,staff)).body.plots.find(p=>p.plot_id===2);
  assert.equal(saved.has_photo,true);assert.equal(saved.photo_version,1);assert.equal(saved.photo_data,undefined);
  assert.equal((await request('/api/plot-entry',entry,admin)).status,409);
  assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM plot_entries WHERE plot_id=2')).n,1);
  const {photo_data,photo_version,...details}=entry;
  assert.equal((await request('/api/plot-entry',details,admin)).status,200);
  assert.equal((await db.get('SELECT photo_version FROM plots WHERE plot_id=2')).photo_version,1);
  assert.equal((await request('/api/plot-entry',{...entry,photo_data:null,photo_version:1},admin)).status,200);
  assert.equal((await request('/api/plot-photo?id=2',undefined,admin)).status,404);
  assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM plot_entries WHERE plot_id=2')).n,3);
});

test('takeover moves the task out of the original queue, still open, and tells admin it needed cover',async t=>{
  const {request,login}=await fixture(t),admin=await login(),owner=await login('andreifurton@gmail.com'),helper=await login('heavenashley@gmail.com');
  assert.equal((await request('/api/request-cover',{task_id:3},owner)).status,200);
  assert.equal((await request('/api/state',undefined,admin)).body.tasks.find(t=>t.task_id===3).needs_cover,true);
  const [invite]=(await request('/api/state',undefined,helper)).body.invites;
  assert.equal((await request('/api/takeover',{task_id:3,invite_id:invite.invite_id,takeover_reason:'Brent is away'},helper)).status,200);
  assert.ok(!(await request('/api/state',undefined,owner)).body.tasks.some(t=>t.task_id===3));
  const moved=(await request('/api/state',undefined,helper)).body.tasks.find(t=>t.task_id===3);
  assert.equal(moved.status,'Pending');assert.equal(moved.completed_at,null);assert.equal(moved.needs_cover,false);
});
test('second demo admin signs in with admin rights',async t=>{
  const {db,request,login}=await fixture(t),second=await login('admin2@gmail.com');
  const {user}=(await request('/api/state',undefined,second)).body;
  assert.equal(user.full_name,'CUAI Admin 2');assert.equal(user.role,'Admin');
  assert.equal((await db.get("SELECT COUNT(*)::int AS n FROM schema_migrations WHERE name='009-reports-and-demo-admin'")).n,1);
});
test('push subscriptions belong to the user who enabled them and can be removed',async t=>{
  const {db,request,login}=await fixture(t),staff=await login('heavenashley@gmail.com');
  const sub={endpoint:'https://push.example/abc',keys:{p256dh:'p',auth:'a'}};
  assert.equal((await request('/api/push-subscribe',{endpoint:'http://bad',keys:sub.keys},staff)).status,400);
  assert.equal((await request('/api/push-subscribe',sub,staff)).status,200);
  assert.equal((await db.get('SELECT user_id AS u FROM push_subscriptions')).u,2);
  assert.equal((await request('/api/push-unsubscribe',{endpoint:sub.endpoint},staff)).status,200);
  assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM push_subscriptions')).n,0);
});

test('admin can update crop catalog records while enforcing uniqueness and RBAC',async t=>{
  const {request,login}=await fixture(t),admin=await login(),staff=await login('heavenashley@gmail.com');
  assert.equal((await request('/api/update-plant',{plant_id:1,crop_name:'Siling Labuyo',variety:'Wild',notes:'Updated notes'},staff)).status,403);
  assert.equal((await request('/api/update-plant',{plant_id:999,crop_name:'Ghost',variety:'',notes:''},admin)).status,404);
  assert.equal((await request('/api/update-plant',{plant_id:1,crop_name:'Garlic',variety:'Allium sativum',notes:'Duplicate'},admin)).status,409);
  assert.equal((await request('/api/update-plant',{plant_id:1,crop_name:'Siling Labuyo',variety:'Native hot',notes:'Water lightly.'},admin)).status,200);
  const updated=(await request('/api/state',undefined,admin)).body.plants.find(p=>p.plant_id===1);
  assert.equal(updated.variety,'Native hot');assert.equal(updated.notes,'Water lightly.');
});

test('paginated tasks endpoint respects role boundaries, filters, and LIMIT/OFFSET',async t=>{
  const {request,login}=await fixture(t),admin=await login(),staff=await login('heavenashley@gmail.com');
  const p1=await request('/api/tasks?page=1&limit=2&status=Open',undefined,admin);
  const p2=await request('/api/tasks?page=2&limit=2&status=Open',undefined,admin);
  assert.equal(p1.status,200);assert.equal(p1.body.items.length,2);assert.equal(p1.body.total,5);assert.equal(p1.body.pages,3);
  assert.equal(p2.body.items.length,2);assert.notEqual(p1.body.items[0].task_id,p2.body.items[0].task_id);
  const staffPage=await request('/api/tasks?page=1&limit=10&status=Open',undefined,staff);
  assert.ok(staffPage.body.items.every(item=>item.assigned_staff_id===2));
});

test('admin backup exports a consistent snapshot and restore replaces data atomically',async t=>{
  const {request,login}=await fixture(t),admin=await login(),staff=await login('heavenashley@gmail.com');
  assert.equal((await request('/api/backup',undefined,staff)).status,403);
  const snap=await request('/api/backup',undefined,admin);
  assert.equal(snap.status,200);assert.equal(snap.body.version,1);assert.ok(snap.body.tables.plants.length>=7);
  assert.equal((await request('/api/plants',{crop_name:'Temporary Crop',variety:'Test',notes:''},admin)).status,200);
  assert.equal((await request('/api/restore',snap.body,staff)).status,403);
  assert.equal((await request('/api/restore',{version:1,tables:{...snap.body.tables,users:[]}},admin)).status,400);
  const restored=await request('/api/restore',snap.body,admin);
  assert.equal(restored.status,200);assert.equal(restored.body.signed_out,true);
  assert.equal((await request('/api/state',undefined,admin)).status,401);
  const freshAdmin=await login();
  assert.ok(!(await request('/api/state',undefined,freshAdmin)).body.plants.some(p=>p.crop_name==='Temporary Crop'));
  assert.equal((await request('/api/plants',{crop_name:'Post Restore Crop',variety:'',notes:''},freshAdmin)).status,200);
});
