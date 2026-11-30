import test from 'node:test';
import assert from 'node:assert/strict';
import { mapPosition, plotBounds, dragPlot, plotOverview, plotHistory, filterHistory, assignedPending, orderStaffTasks, taskDateLabel, dailyProgress, overviewPlots, calendarMonth, notificationKeys, growthStage, plotOccupancy, plotStatus, taskWarnings, taskSummary, reportPeriod, staffReport, greenhouseFrame, bedOnMap, recentlyDone } from '../js/garden.js';

const plot={plot_id:1,plot_code:'GH-01'};
const cycle={cycle_id:1,current_plot_id:1,origin_plot_id:1,crop_name:'Tomato',planted_date:'2026-01-01',harvest_date:'2026-02-01'};
const state={
  cycles:[cycle],entries:[],
  tasks:[
    {plot_id:1,task_type:'Manual watering',status:'Completed',completed_at:'2026-01-15T01:00:00.000Z'},
    {plot_id:1,task_type:'Manual watering',status:'Completed',completed_at:'2026-03-15T01:00:00.000Z'}
  ],
  nutrients:[
    {plot_id:1,nutrient_type:'Fertilizer',product:'Compost',application_date:'2026-01-20'},
    {plot_id:1,nutrient_type:'Fertilizer',product:'New fertilizer',application_date:'2026-03-20'}
  ]
};
test('27 map positions fit their paths and do not overlap',()=>{
  const boxes=Array.from({length:27},(_,i)=>mapPosition(i+1));
  for(const [i,[x,y,w,h]] of boxes.entries()){
    assert.ok(x>=0&&y>=0&&x+w<=100&&y+h<=100);
    for(const [xx,yy,ww,hh] of boxes.slice(i+1))assert.ok(x+w<=xx||xx+ww<=x||y+h<=yy||yy+hh<=y);
  }
});
test('historical crops exclude later watering and fertilizer records',()=>{
  const past=plotHistory(state,plot).find(r=>r.key==='cycle-1');
  assert.equal(past.watered_at,'2026-01-15T01:00:00.000Z');
  assert.equal(past.fertilizer,'Compost');
  assert.equal(past.harvested_at,'2026-02-01');
  const current=plotOverview(state,plot);
  assert.equal(current.watered_at,'2026-03-15T01:00:00.000Z');
});

test('calendar and map mark only the current staff member unfinished assignments',()=>{
  const tasks=[{task_id:1,assigned_staff_id:2,status:'Pending',scheduled_date:'2026-10-15',scheduled_time:'08:00'},{task_id:2,assigned_staff_id:3,status:'Pending',scheduled_date:'2026-10-16'},{task_id:3,assigned_staff_id:2,status:'Completed',scheduled_date:'2026-10-17'}];
  const own=assignedPending(tasks,2);assert.equal(own.length,1);
  const month=calendarMonth('2026-10-22',0,own);
  assert.equal(month.cells.filter(Boolean).length,31);
  assert.equal(month.cells.find(c=>c?.day===15).count,1);
  assert.equal(month.cells.find(c=>c?.day===16).count,0);
  assert.equal(month.cells.find(c=>c?.day===17).count,0);
  assert.equal(calendarMonth('2024-01-31',1,[]).cells.filter(Boolean).length,29);
  assert.equal(calendarMonth('2026-12-01',1,[]).label,'January 2027');
  assert.equal(taskDateLabel('2026-10-21','2026-10-22'),'1 day overdue');
  assert.equal(taskDateLabel('2026-10-22','2026-10-22'),'Today');
  assert.equal(taskDateLabel('2026-10-20','2026-10-22'),'2 days overdue');
  assert.equal(taskDateLabel('2026-10-25','2026-10-22'),'2026-10-25');
  assert.deepEqual(notificationKeys({tasks,user:{role:'Staff',user_id:2},messages:[{message_id:1}]}),['task-1-2026-10-15-08:00']);
  assert.deepEqual(notificationKeys({tasks:[],user:{role:'Staff',user_id:2},messages:[{message_id:1,admin_reply:'Fixed',replied_at:'2026-10-22T01:00:00Z',reply_read_at:null},{message_id:2,admin_reply:'Seen',replied_at:'2026-10-22T02:00:00Z',reply_read_at:'2026-10-22T03:00:00Z'}]}),['reply-1-2026-10-22T01:00:00Z']);
});

test('daily progress counts only own assignments completed on the same Manila day',()=>{
  const task={assigned_staff_id:2,scheduled_date:'2026-10-22',status:'Completed',completed_at:'2026-10-21T16:00:00Z'};
  const tasks=[task,{...task,status:'Pending',completed_at:null},{...task,substitute_staff_id:3},{...task,completed_at:'2026-10-22T16:00:00Z'},{...task,scheduled_date:'2026-10-21'},{...task,assigned_staff_id:3}];
  assert.deepEqual(dailyProgress(tasks,2,'2026-10-22'),{total:4,completed:1});
  assert.deepEqual(dailyProgress(tasks,9,'2026-10-22'),{total:0,completed:0});
});

test('overview lists deduplicate due plots and exclude containers and open spaces from availability',()=>{
  const plots=[{plot_id:1,zone:'Outdoor',occupancy_status:'Occupied'},{plot_id:2,zone:'Greenhouse',parent_plot_id:3,occupancy_status:'Vacant'},{plot_id:3,zone:'Greenhouse',occupancy_status:'Vacant'},{plot_id:4,zone:'Open space',occupancy_status:'Vacant'},{plot_id:5,zone:'Nursery',occupancy_status:'Harvested'},{plot_id:6,zone:'Outdoor',removed_at:'2026-10-01'}];
  const task={plot_id:1,status:'Pending',scheduled_date:'2026-10-22',task_type:'Manual watering'};
  const tasks=[task,task,{...task,task_type:'Fertilizer application'},{...task,task_type:'Harvest'}, {...task,plot_id:2,scheduled_date:'2026-10-23'},{...task,plot_id:5,status:'Completed'}];
  assert.deepEqual(overviewPlots({plots,tasks,today:'2026-10-22'}).map(s=>s.plots.map(p=>p.plot_id)),[[1],[1],[1],[2,5]]);
});

test('fertilizer completion appears in current overview and permanent history',()=>{
  const nutrients=[...state.nutrients,{log_id:99,plot_id:1,nutrient_type:'Fertilizer',product:'Compost tea',application_date:'2026-04-01',applied_at:'2026-04-01T02:00:00.000Z',full_name:'Garden staff',notes:'Applied around the base.'}];
  const entries=[{plot_id:1,cycle_id:null,fertilizer:null,recorded_at:'2026-04-01T01:00:00.000Z'}];
  const data={...state,nutrients,entries};
  assert.equal(plotOverview(data,plot).fertilizer,'Compost tea');
  assert.equal(plotOverview(data,plot).fertilized_at,'2026-04-01T02:00:00.000Z');
  assert.match(plotHistory(data,plot).find(r=>r.key==='nutrient-99').description,/Compost tea.*Garden staff/);
});
test('saved None is preserved and later edits do not alter earlier snapshots',()=>{
  const entries=[
    {entry_id:2,plot_id:1,cycle_id:null,description:'New description',fertilizer:null,fertilized_at:null,recorded_at:'2026-04-01T00:00:00.000Z'},
    {entry_id:1,plot_id:1,cycle_id:null,description:'Old description',fertilizer:'Compost',fertilized_at:'2026-03-20',recorded_at:'2026-03-21T00:00:00.000Z'}
  ];
  assert.equal(plotOverview({...state,entries},plot).fertilizer,null);
  const history=plotHistory({...state,entries},plot);
  assert.equal(history.find(e=>e.entry_id===1).description,'Old description');
  assert.equal(history.find(e=>e.entry_id===1).fertilizer,'Compost');
});
test('search combines quoted crop names, fertilizer and exclusive date tokens',()=>{
  const records=[
    {crop_name:'String beans',description:'Climbing well',fertilizer:'Compost',date:'2026-02-10',type:'Harvested'},
    {crop_name:'Tomato',description:'Ready',fertilizer:null,date:'2026-02-11',type:'Saved update'}
  ];
  assert.equal(filterHistory(records,'crop:"String beans" fertilizer:compost after:2026-02-01 before:2026-03-01').length,1);
  assert.equal(filterHistory(records,'fertilizer:none')[0].crop_name,'Tomato');
  assert.equal(filterHistory(records,'before:2026-02-10').length,0);
  assert.equal(filterHistory(records,'on:2026-02-11','none','2026-02-11','2026-02-11').length,1);
  assert.equal(filterHistory(records,'on:invalid').length,0);
});

test('cleared care fields stay empty until a newer care event is recorded',()=>{
  const entries=[{plot_id:1,cycle_id:null,description:'Resting',watered_at:null,harvested_at:null,fertilizer:null,fertilized_at:null,recorded_at:'2026-04-01T00:00:00.000Z'}];
  const cleared=plotOverview({...state,entries},plot);
  assert.equal(cleared.watered_at,null);
  assert.equal(cleared.harvested_at,null);
  const tasks=[...state.tasks,{plot_id:1,task_type:'Manual watering',status:'Completed',completed_at:'2026-04-02T01:00:00.000Z'}];
  assert.equal(plotOverview({...state,entries,tasks},plot).watered_at,'2026-04-02T01:00:00.000Z');
});


test('plot layout uses saved bounds and clamps moves and all resize corners',()=>{
  assert.deepEqual(plotBounds({map_slot:26}),mapPosition(26));
  assert.deepEqual(plotBounds({map_slot:26,map_x:0,map_y:2,map_w:8,map_h:9}),[0,2,8,9]);
  assert.deepEqual(dragPlot([10,20,15,10],-100,200,'',120),[0,110,15,10]);
  assert.deepEqual(dragPlot([10,20,15,10],4,5,'nw'),[14,25,11,5]);
  assert.deepEqual(dragPlot([10,20,15,10],4,5,'ne'),[10,25,19,5]);
  assert.deepEqual(dragPlot([10,20,15,10],4,5,'sw'),[14,20,11,15]);
  assert.deepEqual(dragPlot([10,20,15,10],4,5,'se'),[10,20,19,15]);
  assert.deepEqual(dragPlot([10,20,15,10],100,100,'nw'),[22,27,3,3]);
  assert.deepEqual(dragPlot([10,20,15,10],100,100,'se'),[10,20,90,80]);
});

test('growth stage uses the planting stage first, then a placeholder age',()=>{
  assert.deepEqual(growthStage({planted_date:'2026-10-15',planting_stage:'Seedling'},'2026-10-25'),{days:10,label:'Seedling'});
  assert.equal(growthStage({planted_date:'2026-09-25'},'2026-10-25').label,'Full-grown plant');
  assert.equal(growthStage({planted_date:'2026-10-24',planting_stage:'Fully grown plant'},'2026-10-25').label,'Full-grown plant');
  assert.equal(plotOccupancy({occupancy_status:'Harvested'}),'Vacant');
});
test('scheduling warns about midday watering, vacant plots and seedling harvests',()=>{
  const scene={today:'2026-10-25',plots:[{plot_id:1,plot_code:'A'},{plot_id:2,plot_code:'B'}],cycles:[{current_plot_id:1,crop_name:'Tomato',planted_date:'2026-10-20'}]};
  const warn=(task_type,scheduled_time,plot_id)=>taskWarnings({task_type,scheduled_time,plot_id},scene).map(w=>w.title);
  assert.match(warn('Manual watering','12:00','1')[0],/not advisable to water/);
  assert.deepEqual(warn('Manual watering','08:00','1'),[]);
  assert.deepEqual(warn('Manual watering','15:00','1'),[]);
  assert.deepEqual(warn('General maintenance','12:00','2'),[]);
  assert.match(warn('Manual watering','08:00','2')[0],/B is vacant/);
  assert.match(warn('Harvest','08:00','1')[0],/still a seedling/);
});
test('plot status puts open work first and rolls greenhouse beds up',()=>{
  const house={plot_id:1,zone:'Greenhouse',occupancy_status:'Vacant'},bed={plot_id:2,zone:'Greenhouse',parent_plot_id:1,occupancy_status:'Occupied'},open={plot_id:3,zone:'Open space',occupancy_status:'Vacant'},empty={plot_id:4,zone:'Outdoor',occupancy_status:'Harvested'};
  const scene=tasks=>({today:'2026-10-25',plots:[house,bed,open,empty],tasks});
  assert.equal(plotStatus(house,scene([])),'growing');
  assert.equal(plotStatus(open,scene([])),'open');
  assert.equal(plotStatus(empty,scene([])),'vacant');
  assert.equal(plotStatus(house,scene([{plot_id:2,status:'Pending',scheduled_date:'2026-10-25'}])),'care');
  assert.equal(plotStatus(bed,scene([{plot_id:2,status:'Pending',scheduled_date:'2026-10-25'},{plot_id:2,status:'Pending',scheduled_date:'2026-10-24'}])),'missed');
  assert.equal(plotStatus(bed,scene([{plot_id:2,status:'Pending',scheduled_date:'2026-10-26'}])),'growing');
  assert.equal(plotStatus(bed,scene([{plot_id:2,status:'Missed',scheduled_date:'2026-10-20'}])),'growing');
});
test('task summary separates missed from ongoing work',()=>{
  const tasks=[{status:'Pending',scheduled_date:'2026-10-24'},{status:'Missed',scheduled_date:'2026-10-10'},{status:'Pending',scheduled_date:'2026-10-25'},{status:'Pending',scheduled_date:'2026-10-26'},{status:'Completed',scheduled_date:'2026-10-24'}];
  const {missed,ongoing,dueToday}=taskSummary(tasks,'2026-10-25');
  assert.equal(missed.length,2);assert.equal(missed[0].scheduled_date,'2026-10-24');assert.equal(ongoing.length,2);assert.equal(dueToday,1);
});
test('report periods run Monday to Sunday and across month ends',()=>{
  const week=reportPeriod('2026-11-07','Weekly');assert.deepEqual([week.from,week.to],['2026-11-02','2026-11-08']);
  const sunday=reportPeriod('2026-11-08','Weekly');assert.equal(sunday.from,'2026-11-02');
  const previous=reportPeriod('2026-11-07','Weekly',-1);assert.deepEqual([previous.from,previous.to],['2026-10-26','2026-11-01']);
  const month=reportPeriod('2026-11-07','Monthly');assert.deepEqual([month.from,month.to,month.label],['2026-11-01','2026-11-30','November 2026']);
  assert.equal(reportPeriod('2026-01-15','Monthly',-1).from,'2025-12-01');
});
test('staff report counts each outcome and credits taken-over work to the new owner',()=>{
  const rows=[
    {assigned_staff_id:2,status:'Completed',scheduled_date:'2026-11-03'},
    {assigned_staff_id:2,status:'Missed',scheduled_date:'2026-11-04'},
    {assigned_staff_id:2,status:'Pending',scheduled_date:'2026-11-05'},
    {assigned_staff_id:2,status:'Pending',scheduled_date:'2026-11-09',covered_for_id:3},
    {assigned_staff_id:2,status:'Completed',scheduled_date:'2026-10-30'},
    {assigned_staff_id:3,status:'Pending',scheduled_date:'2026-11-06'}
  ];
  const report=staffReport(rows,2,{from:'2026-11-02',to:'2026-11-30'},'2026-11-07');
  assert.deepEqual([report.assigned,report.completed,report.missed,report.ongoing,report.takenOver,report.rate],[4,1,2,1,1,33]);
  assert.equal(staffReport(rows,3,{from:'2026-11-02',to:'2026-11-30'},'2026-11-07').handedOver,1);
  assert.equal(staffReport([],2,{from:'2026-11-02',to:'2026-11-08'},'2026-11-07').rate,null);
});

test('greenhouse beds keep the greenhouse shape and scale onto the garden map',()=>{
  const wide={map_x:10,map_y:20,map_w:40,map_h:20},tall={map_x:0,map_y:0,map_w:10,map_h:20};
  assert.deepEqual(greenhouseFrame(wide),[100,50]);
  assert.deepEqual(greenhouseFrame(tall),[50,100]);
  assert.deepEqual(bedOnMap(wide,{map_x:50,map_y:25,map_w:50,map_h:25}),[30,30,20,10]);
  assert.deepEqual(bedOnMap(wide,{map_x:90,map_y:40,map_w:30,map_h:30}),[46,36,4,4]);
  assert.deepEqual(dragPlot([10,10,30,30],100,100,'',50,60),[30,20,30,30]);
});

test('done tasks drop off the list a week after completion',()=>{
  const done=(completed_at,status='Completed')=>({status,completed_at,scheduled_date:'2026-11-01'});
  assert.equal(recentlyDone(done('2026-11-09T02:00:00.000Z'),'2026-11-15'),true);
  assert.equal(recentlyDone(done('2026-11-08T02:00:00.000Z'),'2026-11-15'),false);
  assert.equal(recentlyDone(done(null,'Skipped'),'2026-11-07'),true);
  assert.equal(recentlyDone(done(null,'Skipped'),'2026-11-08'),false);
  assert.equal(recentlyDone({status:'Pending',scheduled_date:'2026-11-15'},'2026-11-15'),false);
});

test('staff tasks put due today on top and upcoming at the bottom',()=>{
  const tasks=[
    {task_id:1,scheduled_date:'2026-12-02',scheduled_time:'08:00'},
    {task_id:2,scheduled_date:'2026-12-01',scheduled_time:'08:00'},
    {task_id:3,scheduled_date:'2026-11-30',scheduled_time:'20:00'},
    {task_id:4,scheduled_date:'2026-11-30',scheduled_time:'08:00'},
    {task_id:5,scheduled_date:'2026-11-29',scheduled_time:'09:00'}
  ];
  assert.deepEqual(orderStaffTasks(tasks,'2026-11-30').map(t=>t.task_id),[4,3,5,2,1]);
});
