import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDeliveryTask,advanceDeliveryTask,validateDeliveryTask,taskElapsedSeconds} from '../delivery-task.mjs';
const admin={id:'admin-id',name:'管理员',role:'admin'},driver={id:'driver-a',name:'司机甲',role:'driver'},other={id:'driver-b',name:'司机乙',role:'driver'};
const delivery=()=>({id:'delivery-a',stores:[5,3],items:[{barcode:'BATCH-A',store_number:5,quantity:8},{barcode:'BATCH-B',store_number:3,quantity:3}]});
const at=seconds=>new Date(Date.UTC(2026,11,7,12,0,seconds)).toISOString();
test('admin links the exact existing destination order to an active driver; assignment does not start timing',()=>{
 const d=delivery(),task=createDeliveryTask(d,admin,driver,at(0));assert.equal(task.assignee_id,driver.id);assert.deepEqual(task.stops.map(s=>s.store_number),[5,3]);assert.equal(task.started_at,null);assert.equal(task.status,'assigned');assert.throws(()=>createDeliveryTask(d,driver,other,at(0)),/管理员/);assert.throws(()=>createDeliveryTask(d,admin,{...driver,active:false},at(0)),/可用/);
});
test('only the assigned active driver can accept, and repeat acceptance cannot reset the original timestamp',()=>{
 const d=delivery();d.task=createDeliveryTask(d,admin,driver,at(0));assert.throws(()=>advanceDeliveryTask(d,other,'accept',{revision:1},at(10)),/自己/);assert.throws(()=>advanceDeliveryTask(d,admin,'accept',{revision:1},at(10)),/自己/);assert.throws(()=>advanceDeliveryTask(d,{...driver,active:false},'accept',{revision:1},at(10)),/停用/);
 d.task=advanceDeliveryTask(d,driver,'accept',{revision:1},at(10));assert.equal(d.task.started_at,at(10));assert.equal(d.task.stops[0].started_at,at(10));assert.throws(()=>advanceDeliveryTask(d,driver,'accept',{revision:2},at(20)),/重新/);assert.equal(d.task.started_at,at(10));
});
test('ordered stop completion persists independent times and automatically completes the whole delivery',()=>{
 const d=delivery();d.task=createDeliveryTask(d,admin,driver,at(0));d.task=advanceDeliveryTask(d,driver,'accept',{revision:1},at(10));assert.throws(()=>advanceDeliveryTask(d,driver,'complete-stop',{revision:2,store_number:3},at(20)),/顺序/);
 d.task=advanceDeliveryTask(d,driver,'complete-stop',{revision:2,store_number:5},at(40));assert.equal(d.task.status,'in_progress');assert.equal(d.task.stops[1].started_at,at(40));d.task=advanceDeliveryTask(d,driver,'complete-stop',{revision:3,store_number:3},at(100));assert.equal(d.task.status,'completed');assert.equal(taskElapsedSeconds(d.task.started_at,d.task.completed_at),90);assert.equal(taskElapsedSeconds(d.task.stops[0].started_at,d.task.stops[0].completed_at),30);assert.equal(taskElapsedSeconds(d.task.stops[1].started_at,d.task.stops[1].completed_at),60);
 assert.throws(()=>advanceDeliveryTask(d,driver,'complete-stop',{revision:4,store_number:3},at(110)),/已完成/);assert.equal(taskElapsedSeconds(d.task.started_at,d.task.completed_at,at(1000)),90);
});
test('a persisted task survives reload without restarting; stale versions and malformed histories are rejected',()=>{
 const d=delivery();d.task=createDeliveryTask(d,admin,driver,at(0));d.task=advanceDeliveryTask(d,driver,'accept',{revision:1},at(10));const reloaded=JSON.parse(JSON.stringify(d));assert.equal(taskElapsedSeconds(reloaded.task.started_at,null,at(70)),60);assert.throws(()=>advanceDeliveryTask(reloaded,driver,'complete-stop',{revision:1,store_number:5},at(70)),/更新/);
 const bad=structuredClone(reloaded.task);bad.stops[1].started_at=at(20);assert.throws(()=>validateDeliveryTask(bad,d),/提前/);const badOrder=structuredClone(reloaded.task);badOrder.stops.reverse();assert.throws(()=>validateDeliveryTask(badOrder,d),/顺序/);
});
