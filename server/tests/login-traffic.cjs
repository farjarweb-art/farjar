// Run with node --require tsx/cjs tests/login-traffic.cjs inside server.
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
Object.assign(process.env,{NODE_ENV:'development',DATABASE_URL:'postgresql://localhost/test',JWT_SECRET:'test-only-unused-secret'});
const {limitApiTraffic,authLimiter} = require('../src/middleware/rateLimit.ts');
const app=express();
app.use(limitApiTraffic);
app.get('/site/settings',(_,res)=>res.sendStatus(200));
app.post('/auth/login',authLimiter,(_,res)=>res.sendStatus(401));
(async()=>{
  const agent=request(app);
  for(let i=0;i<300;i++) await agent.get('/site/settings').expect(200);
  await agent.get('/site/settings').expect(429);
  for(let i=0;i<10;i++) await agent.post('/auth/login').expect(401);
  await agent.post('/auth/login').expect(429);
  console.log('Independent budgets and auth protection passed');
})().catch(e=>{console.error(e); process.exitCode=1});
