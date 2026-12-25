import {demo,route,pack,unpack,Trip,idx,cloud} from './engine.mjs'
import assert from 'node:assert/strict'
const a=demo()
assert.deepEqual(a,unpack(pack(a)))
const p=route(a)
assert.ok(!p.error)
assert.equal(p.points[0],a.base)
assert.equal(p.points.at(-1),a.base)
assert.deepEqual(p.legs.map(k=>p.points[k]),[...a.stops,a.base])
assert(p.points.every(i=>p.free[i]))
assert(route({...a,stops:[a.base]}).error)
assert(route({...a,stops:[a.stops[0],a.stops[0]]}).error)
assert.equal(cloud({n:60,centre:[0,0,0],xyz:'!'.repeat(480)},[0,0,0,0,0,0,1]),undefined)
for(const delay of [10,15,25]){
 const trial=new Trip(p)
 trial.guest=true;trial.inhibit=true;trial.step(.1,delay)
 trial.guest=false
 for(let i=0;i<delay*10-1;i++)trial.step(.1,delay)
 assert.equal(trial.offers,0);assert.equal(trial.index,0)
 trial.confirmedSince=1;trial.pause();assert.equal(trial.confirmedSince,0)
 trial.paused=false
 for(let i=0;i<29;i++)trial.step(.1,delay)
 assert.equal(trial.index,0)
 for(let i=0;i<5;i++)trial.step(.1,delay)
 assert(trial.index>0)
}
const test=demo()
test.zones.push(test.stops[1])
assert.equal(route(test).points.length,0)
test.zones=[]
for(let j=48;j<113;j++)test.grid[idx(78,j)]=0
assert.equal(route(test).points.length,0)
const g=new Trip(p)
function wait(n){for(let i=0;i<Math.round(10*n);i++)g.step(.1,10)}
wait(2)
let i=g.index
g.guest=true
wait(1);assert.equal(g.offers,1);wait(2)
g.guest=false;g.hand=true
wait(13);assert.equal(i,g.index)
g.hand=false;wait(2);assert.equal(i,g.index)
g.thing=true;wait(3);assert.equal(i,g.index)
g.thing=false;wait(4);assert(g.index>i)
g.guest=true;wait(1);assert.equal(g.offers,1)
g.guest=false;wait(7);g.guest=true;wait(1);assert.equal(g.offers,2)
g.guest=false;wait(4);i=g.index;wait(3);assert.equal(i,g.index)
g.fault=true;wait(1);g.fault=false
wait(10);assert(g.paused);assert.equal(i,g.index)
g.paused=false;wait(60);assert(g.done);assert.equal(p.points[g.index],a.base)
console.log("Test route passed")
