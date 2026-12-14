// VERSION 1.1 — isolate feedback keyboard events from legacy practice shortcuts
(() => {
'use strict';
const game=document.body.dataset.feedbackPractice, version=document.body.dataset.feedbackVersion;
if(!game || document.getElementById('wurd-feedback-dialog')) return;
const key='wurd-feedback-visitor'; let visitor;
try { visitor=localStorage.getItem(key); if(!visitor){visitor=crypto.randomUUID();localStorage.setItem(key,visitor);} } catch {visitor=crypto.randomUUID();}
const settings=document.querySelector('.settings,.toolbar,.controls-panel');
if(!settings)return;
let started=0, lastContext=null;
const context=()=>{
 const c={version, elapsed_session_seconds:started?Math.round((Date.now()-started)/1000):0};
 settings.querySelectorAll('select[id],input[type=number][id],input[type=range][id]').forEach(e=>{c[e.id]=e.value;});
 for(const id of ['attempts','repValue','plays','throws','roundsCompleted','tempoDisplay']) {const e=document.getElementById(id);if(e)c[id]=e.textContent.trim();}
 try { const pad=Array.from(navigator.getGamepads()).find(Boolean);if(pad)c.controller=pad.id.slice(0,160); }catch{}
 return c;
};
const button=document.createElement('button');button.type='button';button.className='wurd-feedback-button';button.textContent='💬 Feedback / Suggestions';settings.append(button);
const dialog=document.createElement('dialog');dialog.id='wurd-feedback-dialog';dialog.innerHTML=`<form><h2>Help improve this practice</h2><p>What would make this practice more useful or realistic?</p><label>Feedback type<select name="category"><option value="suggestion">Improvement suggestion</option><option value="bug">Report a bug</option><option value="realism">Gameplay realism</option><option value="feature">New feature request</option><option value="other">Other</option></select></label><label>Your feedback<textarea name="message" required minlength="3" maxlength="2000" rows="5"></textarea></label><label>Discord username (optional)<input name="discord" maxlength="100" autocomplete="off" placeholder="Your Discord username"></label><label class="wf-check"><input type="checkbox" name="contact"> You may contact me on Discord about this feedback.</label><label hidden>Website<input name="website" tabindex="-1" autocomplete="off"></label><p class="wf-note">No account required. Your browser ID, practice settings, controller type and available session details are included. Feedback is stored privately and may be sent to the administrator's private Discord channel.</p><p role="status" class="wf-status"></p><div class="wf-actions"><button type="button" class="wf-close">Close</button><button type="submit">Submit feedback</button></div></form>`;
document.body.append(dialog);
// Keep native typing, editing, Tab, Enter and Escape behavior intact.
// The practice engines listen on document/window in the bubbling phase.
for (const type of ['keydown', 'keyup', 'keypress']) {
    dialog.addEventListener(type, event => event.stopPropagation());
}

const form=dialog.querySelector('form'), status=dialog.querySelector('.wf-status'), submit=form.querySelector('[type=submit]');
function open(){if(dialog.open)return; lastContext=started?context():(lastContext||context()); window.dispatchEvent(new CustomEvent('wurd:practice-stop'));window.WurdPracticeControls?.setPaused(false);if(document.fullscreenElement)document.exitFullscreen().catch(()=>{});started=0;status.textContent='';dialog.showModal();}
button.addEventListener('click',open);
dialog.querySelector('.wf-close').onclick=()=>dialog.close();
form.addEventListener('submit',async e=>{e.preventDefault();if(submit.disabled)return;const f=new FormData(form);if(f.get('contact')&&!String(f.get('discord')).trim()){status.textContent='Enter your Discord username if you want a response.';return;}submit.disabled=true;status.textContent='Sending…';try{const r=await fetch('/api/practice-feedback',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({practice:game,visitor,category:f.get('category'),message:f.get('message'),discord:f.get('discord'),contact:f.has('contact'),website:f.get('website'),context:lastContext||context()})});const d=await r.json();if(!r.ok||!d.ok)throw Error(d.error||'Submission failed');form.reset();status.textContent=`Thank you! Feedback #${d.id} received.`;try{localStorage.setItem('wurd-feedback-reminder-'+game,String(Date.now()));}catch{}}catch(e){status.textContent=e.message||'Unable to send. Please try again.';}finally{submit.disabled=false;}});
function start(){started=Date.now();lastContext=null;}
window.addEventListener('wurd:practice-start',start);
settings.querySelector('#startBtn,#start')?.addEventListener('click',start,{capture:true});
window.addEventListener('wurd:practice-stop',()=>{if(!started)return;lastContext=context();const elapsed=Date.now()-started;started=0;if(elapsed<900000||dialog.open)return;try{const k='wurd-feedback-reminder-'+game;if(Date.now()-Number(localStorage.getItem(k)||0)<604800000)return;localStorage.setItem(k,String(Date.now()));}catch{return;}button.textContent='💬 Have a suggestion? Give feedback';}, {capture:true});
})();
