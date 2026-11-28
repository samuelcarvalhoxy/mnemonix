import {test} from 'node:test';
import assert from 'node:assert/strict';
import {shouldInvite,isInstalled,installGuide,REMIND_AFTER} from '../public/assets/install.js';
const now = 1800000000000;
const state = {installed:false,hash:'#inicio',dismissedAt:0,now};
test('first visit immediately offers installation, including login',()=>{
  assert.equal(shouldInvite(state),true);
  assert.equal(shouldInvite({...state,hash:'#auth/login'}),true);
});
test('dismissal is remembered for seven days',()=>{
  assert.equal(shouldInvite({...state,dismissedAt:now-1}),false);
  assert.equal(shouldInvite({...state,dismissedAt:now-REMIND_AFTER}),true);
  assert.equal(shouldInvite({...state,dismissedAt:NaN}),true);
});
test('installed contexts and password recovery or confirmation do not get an invite',()=>{
  assert.equal(shouldInvite({...state,installed:true}),false);
  for(const hash of ['#auth/reset/secret','#auth/verify/secret'])assert.equal(shouldInvite({...state,hash}),false);
});
test('installed display mode and iOS standalone are recognized',()=>{
  const win = {matchMedia:query=>({matches:query.includes('standalone')})};
  assert.equal(isInstalled(win,{}),true);
  assert.equal(isInstalled({matchMedia:()=>({matches:false})},{standalone:true}),true);
  assert.equal(isInstalled({matchMedia:()=>({matches:false})},{}),false);
});
test('guides distinguish Android, iOS/iPadOS, and desktop',()=>{
  assert.match(installGuide({userAgent:'Android'}).text,/Chrome/);
  assert.match(installGuide({userAgent:'iPhone'}).text,/Compartilhar/);
  assert.match(installGuide({platform:'MacIntel',maxTouchPoints:5}).text,/Compartilhar/);
  assert.match(installGuide({userAgent:'Windows'}).text,/Edge/);
});
