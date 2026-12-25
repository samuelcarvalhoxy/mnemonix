import {mountInstall} from './install.js';
import {placeView, mountPlace, unmountPlaceVoice} from './place.js';
import {drawOrbit} from './art.js';
import {account, authScreen, catalog, dashboard, detail, genericDialog, legalDialog, legalPage, library, progress, running, shell, supportPage} from './views.js';
import {initAnalytics, setAnalyticsOptIn, trackAnalytics} from './analytics.js';
import {TERMS_VERSION} from './legal.js';
import {MODES, SUITS, day, emptyProgress, levelFor, makeRound, normalize, reviewResult} from './training.js';
import {applyChange, clearAccountLocal, getAccountCopy, getPending, loadGuest, parseBackup, putAccountCopy, putPending, request, saveGuest} from './progress.js';
import {checkQuota} from './limits.js';
import {completeFlushItem, enqueueChange, flushPayload, isQuotaError, markQuotaBlocked, nextFlushIndex, reconcileBlocked} from './sync-queue.js';

const root = document.querySelector('#app');
const announcement = document.querySelector('#announcement');
const titles = {inicio: 'Início', treinos: 'Treinos', treino: 'Treino', progresso: 'Meu progresso', biblioteca: 'Biblioteca', conta: 'Minha conta', auth: 'Acesso', legal: 'Legal', suporte: 'Suporte'};
const memory = {
  user: null, registration: null, data: loadGuest(), sync: 'Progresso neste aparelho', pending: [],
  filter: 'Todas', chosen: '', loadVersion: 0, run: null, options: {}, authEmail: '', authNote: '', authError: false
};
let syncing = false;
let inFlightId = null; // PV-13/M134: operacao em voo e imutavel na fila
let orbitWatch;
const installation = mountInstall();
let lastPath = '';

const parts = () => (location.hash.slice(1) || 'inicio').split('/');
const navigate = path => {
  if (location.hash === '#' + path) render(true);
  else location.hash = path;
};
const announce = text => { announcement.textContent = text; };
// PV-12: plano vigente vem da sessao do servidor; visitante = Gratis.
const currentPlan = () => memory.user?.limits?.id || memory.user?.plan || 'free';
const fitsQuota = (id, doc) => !doc || checkQuota({plan: currentPlan(), texts: memory.data.library.texts || {}, change: {id, doc}}).ok;
const find = selector => root.querySelector(selector);
const planNoticeKey = 'mnemonix_plan_notice_' + TERMS_VERSION;
const dismissPlanNotice = () => { try { localStorage.setItem(planNoticeKey, 'dismissed'); } catch {} };
const showPlanNotice = user => { if (!user) return false; try { return localStorage.getItem(planNoticeKey) !== 'dismissed'; } catch { return true; } };
function setMessage(id, text, error = false) {
  const node = find('#' + id);
  if (!node) return;
  node.textContent = text;
  node.classList.toggle('error', error);
}
function setSync(text) {
  memory.sync = text;
  const badge = find('#sync-status');
  if (badge) badge.textContent = text;
  setMessage('account-sync', text);
}
function render(focus = false) {
  unmountPlaceVoice();
  const [page, secondary] = parts();
  const current = Object.hasOwn(titles,page) ? page : 'inicio';
  const auth = current === 'auth' ? secondary || 'login' : memory.user && !memory.user.terms ? 'accept' : current === 'conta' && !memory.user ? 'login' : null;
  orbitWatch?.disconnect();
  document.title = (titles[current] || 'Início') + ' · MnemolumeApp';
  if (auth) {
    root.innerHTML = authScreen(auth, {email: memory.authEmail, note: memory.authNote, error: memory.authError, registration: memory.registration});
  } else {
    let view;
    const {data, user, filter, run} = memory;
    if (current === 'treino' && secondary === 'john-place') view = placeView();
    else if (current === 'treino' && run && run.key === secondary) view = running(run);
    else if (current === 'treino' && Object.hasOwn(MODES,secondary)) view = detail(secondary, data, memory.options[secondary] || {});
    else if (current === 'treinos') view = catalog(data, filter, true);
    else if (current === 'progresso') view = progress(data);
    else if (current === 'biblioteca') view = library(data, secondary, memory.chosen);
    else if (current === 'legal') view = legalPage(secondary === 'privacidade' ? 'privacy' : 'terms');
    else if (current === 'suporte') view = supportPage();
    else if (current === 'conta') {
      const guest = loadGuest();
      view = account(data,user,memory.sync,guest.events.length > 0 || Object.keys(guest.library.major || {}).length > 0 ||
        Object.keys(guest.library.dominic || {}).length > 0 || guest.library.study?.length > 0 || guest.library.places?.length > 0 || Object.values(guest.library.texts||{}).some(v=>v.doc));
    } else view = dashboard(data,user,filter);
    root.innerHTML = shell(view, current === 'treino' ? 'treinos' : current, user, memory.sync, showPlanNotice(user));
    mountPlace(find('#place-root'),{identity:user?.id||'guest',plan:user?.plan||'free',limits:user?.limits,getData:()=>memory.data,save,track:(name,module)=>trackAnalytics(name,{module})});
    const canvas = find('#orbit');
    if (canvas) {
      orbitWatch = new ResizeObserver(() => drawOrbit(canvas));
      orbitWatch.observe(canvas);
    }
  }
  installation.refresh();
  if (focus) {
    window.scrollTo(0,0);
    find('#content')?.focus({preventScroll:true});
  }
}

function save(change) {
  const user = memory.user;
  applyChange(memory.data, change);
  if (!user) {
    setSync(saveGuest(memory.data) ? 'Progresso neste aparelho' : 'Armazenamento local indisponível');
    return;
  }
  // PV-13: excluir/reduzir o texto recusado por cota substitui a operacao
  // rejeitada; excluir outro texto marca a liberacao de espaco (sync-queue.js).
  enqueueChange(memory.pending, change, () => crypto.randomUUID(), {inFlightId});
  if (putPending(user, memory.pending)) setSync('Aguardando sincronização');
  else setSync('Falha ao guardar cópia local. Mantenha esta aba aberta.');
  void flush();
}
async function flush(options) {
  const user = memory.user;
  if (syncing || !user || !user.terms || !memory.pending.length) return;
  syncing = true;
  let current = null;
  try {
    // PV-13: item bloqueado por cota nao e reenviado sem resolucao do
    // usuario (ou retry explicito); so a exclusao marcada quotaRelease
    // pode ser aplicada antes dele. Sem loop de 409.
    let retryBlocked = Boolean(options?.retryBlocked);
    while (memory.user?.id === user.id && memory.pending.length) {
      const index = nextFlushIndex(memory.pending, {retryBlocked});
      if (index < 0) break;
      retryBlocked = false;
      current = memory.pending[index];
      inFlightId = current.id;
      setSync('Sincronizando…');
      let state;
      try {
        ({state} = await request('data',flushPayload(current)));
      } catch (error) {
        if (memory.user?.id === user.id && isQuotaError(error) && memory.pending.includes(current)) {
          // PV-13: persiste rascunho + conflito; se o usuario ja excluiu/
          // reduziu esse texto com a operacao em voo, reconcilia e continua.
          markQuotaBlocked(current);
          if (reconcileBlocked(memory.pending)) {
            putPending(user,memory.pending);
            current = null;
            inFlightId = null;
            continue;
          }
          putPending(user,memory.pending);
        }
        inFlightId = null;
        throw error;
      }
      if (memory.user?.id !== user.id) { inFlightId = null; return; }
      completeFlushItem(memory.pending, current);
      current = null;
      inFlightId = null;
      putPending(user,memory.pending);
      putAccountCopy(user,state);
      memory.data = memory.pending.reduce(applyChange,state);
    }
    if (memory.user?.id === user.id) {
      if (memory.pending[0]?.quotaBlocked) setSync('Limite do plano atingido. Seu rascunho ficou guardado neste aparelho; reduza o texto ou exclua outro para sincronizar.');
      else setSync(memory.pending.length ? 'Aguardando sincronização' : 'Sincronizado');
    }
  } catch (error) {
    if (memory.user?.id === user.id) {
      const quota = isQuotaError(error);
      // PV-13: persiste rascunho + estado do conflito no item pendente.
      if (quota && current && memory.pending.includes(current)) {
        markQuotaBlocked(current);
        putPending(user,memory.pending);
      }
      const text = quota ? 'Limite do plano atingido. Seu rascunho ficou guardado neste aparelho; reduza o texto ou exclua outro para sincronizar.' : error.status === 401 ? 'Sessão expirada. Entre para sincronizar.' : 'Sincronização pendente';
      setSync(text); if (quota) announce(text);
    }
  } finally {
    syncing = false;
    if (memory.user?.id && memory.user.id !== user.id && memory.pending.length) void flush();
  }
}
async function activate(user, rerender = true) {
  const attempt = ++memory.loadVersion;
  // PV-13/headless: sessao lenta nao pode apagar um treino John Place ja
  // aberto (fase "Estou pronto" nao tem formulario). Preserva textos criados
  // durante o carregamento e nao re-renderiza por cima do treino em curso.
  const placeInProgress = () => parts()[0] === 'treino' && parts()[1] === 'john-place' && Boolean(find('#place-stage'));
  const guestTexts = placeInProgress() ? {...(memory.data.library?.texts || {})} : {};
  const keepGuestTexts = () => {
    const texts = {...(memory.data.library?.texts || {})};
    for (const [id, value] of Object.entries(guestTexts)) if (value?.doc && !texts[id]?.doc) texts[id] = value;
    memory.data = {...memory.data, library: {...memory.data.library, texts}};
  };
  memory.user = user;
  if (!user) {
    memory.data = loadGuest();
    memory.pending = [];
    setSync('Progresso neste aparelho');
    if (rerender && !placeInProgress()) render(false);
    return;
  }
  memory.pending = getPending(user);
  memory.data = memory.pending.reduce(applyChange,getAccountCopy(user) || emptyProgress());
  keepGuestTexts();
  setSync('Carregando progresso…');
  if (rerender && !placeInProgress()) render(false);
  if (!user.terms) return;
  try {
    const {state} = await request('data');
    if (attempt !== memory.loadVersion) return;
    putAccountCopy(user,state);
    memory.data = memory.pending.reduce(applyChange,state);
    keepGuestTexts();
    setSync(memory.pending.length ? 'Aguardando sincronização' : 'Sincronizado');
    if (!memory.run && !placeInProgress() && !find('form:focus-within') && !find('[data-place-form="recall"]') && !find('dialog[open]')) render(false);
  } catch (error) {
    if (attempt === memory.loadVersion) setSync(error.status === 401 ? 'Sessão expirada. Entre novamente.' : 'Progresso local disponível');
  }
  if (attempt === memory.loadVersion) void flush({retryBlocked:true});
}

function start(key, options) {
  if (!Object.hasOwn(MODES,key)) return;
  const level = Math.max(1, Math.min(levelFor(memory.data.events,key), Number(options.level) || 1));
  memory.options[key] = {...options,level};
  const round = makeRound(key,level,memory.data.library,memory.data.reviews,options);
  memory.run = {key, level, options, round, step: round.preview ? 'study' : round.kind === 'flash' ? 'flash' : 'memorize',
    index:0, revealed:false, correct:0, started:Date.now(), feedback:[], reviews:{}, answers:[], suit:SUITS[0].key};
  render(true);
}
function finish() {
  const run = memory.run;
  const before = levelFor(memory.data.events, run.key);
  run.step = 'result';
  save({event:{id:crypto.randomUUID(), mode:run.key, level:run.level, correct:run.correct, total:run.round.items.length,
    seconds:Math.min(86400,Math.floor((Date.now() - run.started)/1000)), at:Date.now()}, reviews:run.reviews});
  trackAnalytics('training_completed',{module:run.key});
  run.levelUp = levelFor(memory.data.events,run.key) > before;
  render(true);
  announce('Treino concluído. ' + run.correct + ' acertos.');
}
function rate(hit) {
  const run = memory.run;
  if (!run?.revealed || run.step !== 'flash') return;
  const item = run.round.items[run.index];
  const id = run.key + ':' + item.id + (run.options.reverse ? ':reverse' : '');
  run.reviews[id] = reviewResult(memory.data.reviews[id],hit);
  run.feedback.push({question:item.front, expected:item.back, hit});
  if (hit) run.correct++;
  run.index++;
  run.revealed = false;
  if (run.index >= run.round.items.length) finish();
  else {
    render(false);
    find('[data-action="reveal"]')?.focus({preventScroll:true});
    announce('Cartão ' + (run.index + 1) + ' de ' + run.round.items.length);
  }
}
function answer(values) {
  const run = memory.run;
  const {round} = run;
  const actual = round.kind === 'cards' ? run.answers : round.kind === 'numbers' ? String(values.answer || '').split('')
    : round.places.map((_, i) => values['part' + i]);
  run.feedback = round.items.map((expected, i) => {
    const value = actual[i] || '';
    return {expected, actual:value, hit:normalize(expected) === normalize(value), question:round.places?.[i]};
  });
  run.correct = run.feedback.filter(item => item.hit).length;
  finish();
}
function modal(html) {
  const node = find('#modal');
  node.innerHTML = html;
  if (!node.open) node.showModal();
}
function download() {
  const blob = new Blob([JSON.stringify({schemaVersion:3, exportedAt:new Date().toISOString(), state:memory.data},null,2)], {type:'application/json'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'mnemolumeapp-' + day(Date.now()) + '.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
function showUserMessage(text, isError = false) {
  memory.authNote = text;
  memory.authError = isError;
  setMessage('authfeedback',text,isError);
}
async function handleAuth(form, values) {
  const action = form.dataset.view;
  const [,, token] = parts();
  const payload = {...values, terms:values.terms === 'on', offers:values.offers === 'on', analyticsConsent:values.analyticsConsent === 'on', termsVersion:TERMS_VERSION, token};
  if (values.email) memory.authEmail = values.email;
  if (values.identifier && values.identifier.includes('@')) memory.authEmail = values.identifier;
  const result = await request('auth', {...payload, action});
  if (action === 'verify' && payload.analyticsConsent) setAnalyticsOptIn(true);
  showUserMessage(result.message || '');
  if (result.user) {
    if (action === 'accept' && result.user.terms) dismissPlanNotice();
    memory.run = null;
    void activate(result.user, false);
    navigate(result.user.terms ? 'inicio' : 'auth/accept');
  } else if (action === 'signup') navigate('auth/confirm');
  else if (action === 'verify' || action === 'reset') {
    sessionStorage.setItem('mnemonix_login_notice', result.message);
    location.replace('#auth/login');
  }
}
async function logout(discardPending = false) {
  const user = memory.user;
  try {
    if (user && memory.pending.length && !discardPending) {
      setSync('Sincronizando antes de sair…');
      await flush();
      while (syncing) await new Promise(resolve => setTimeout(resolve, 100));
      if (memory.user?.id === user.id && memory.pending.length) {
        modal(genericDialog('Alterações ainda não sincronizadas',
          'Há alterações neste aparelho que ainda não chegaram à conta. Para proteger sua privacidade, sair agora apagará a cópia local e essas alterações pendentes. Se quiser preservá-las, cancele e tente sincronizar novamente.',
          'logout-discard','Sair e apagar pendências','close'));
        setMessage('feedback','Sincronização pendente. Saída não concluída.',true);
        return;
      }
    }
    await request('auth', {action:'logout'});
    if (user) clearAccountLocal(user, {discardPending});
    memory.run = null;
    await activate(null,false);
    memory.authNote = '';
    navigate('inicio');
  } catch (error) {
    if (parts()[0] === 'auth') showUserMessage(error.message,true);
    else setMessage('feedback',error.message,true);
  }
}

document.addEventListener('submit', async event => {
  const form = event.target;
  const key = form.dataset.form;
  if (!key) return;
  event.preventDefault();
  if (form.dataset.busy) return;
  const button = form.querySelector('[type=submit]');
  const values = Object.fromEntries(new FormData(form));
  if (key === 'start') return start(form.dataset.mode,{...values, reverse:values.reverse === 'on'});
  if (key === 'answer') return answer(values);
  form.dataset.busy = '1';
  button.disabled = true;
  const feedback = key === 'auth' ? 'authfeedback' : key === 'privacy' ? 'privacy-feedback' : key === 'password' ? 'password-feedback' : 'feedback';
  setMessage(feedback,'');
  try {
    if (key === 'auth') await handleAuth(form,values);
    if (key === 'major') save({library:{major:{[form.dataset.number]:{word:values.word.trim(),hint:values.hint.trim()}}}});
    if (key === 'dominic') {
      const pair = [values.person.trim(),values.action.trim()];
      if (pair.some(item => !item)) throw new Error('Preencha a pessoa e a ação.');
      save({library:{dominic:{[form.dataset.number]:pair}}});
    }
    if (key === 'study') {
      const cards = memory.data.library.study || [];
      if (cards.length >= 200) throw new Error('O limite é de 200 cartões. Remova um cartão para incluir outro.');
      if (!values.front.trim() || !values.back.trim()) throw new Error('Informe a pergunta e a resposta.');
      save({library:{study:[...cards,{id:crypto.randomUUID(),front:values.front.trim(),back:values.back.trim()}]}});
      render(false);
    }
    if (key === 'places') {
      const places = values.places.split('\n').map(place => place.trim()).filter(Boolean);
      if ((places.length > 0 && places.length < 3) || places.length > 15 || places.some(place => place.length > 75)) throw new Error('Informe de 3 a 15 pontos com até 75 caracteres cada.');
      save({library:{places}});
    }
    if (key === 'offers') save({preferences:{offers:values.offers === 'on'}});
    if (key === 'analytics') {
      const enabled = values.analytics === 'on';
      const result = await request('analytics',{action:'consent',enabled});
      if (result.enabled === false) {
        setAnalyticsOptIn(false);
        setMessage(feedback,'Analytics desligado no servidor; nenhuma preferência foi ativada.',true);
      } else {
        setAnalyticsOptIn(enabled);
        setMessage(feedback,'Preferência atualizada.');
      }
    }
    if (key === 'privacy') {
      const result = await request('data',{action:'privacy',...values});
      form.reset();
      setMessage(feedback,result.message);
    }
    if (key === 'password') {
      const result = await request('auth',{action:'change_password',...values});
      form.reset();
      setMessage(feedback,result.message);
    }
    if (['major','dominic','study','places'].includes(key)) setMessage(feedback,'Guardado.');
    if (key === 'offers') setMessage(feedback,'Preferência atualizada.');
  } catch (error) {
    if (key === 'auth') showUserMessage(error.message,true);
    else setMessage(feedback,error.message,true);
  } finally {
    delete form.dataset.busy;
    button.disabled = false;
  }
});

document.addEventListener('change', async event => {
  const {target} = event;
  if (target.name === 'pair') {
    memory.chosen = target.value;
    render(false);
    find('[name="pair"]')?.focus({preventScroll:true});
  }
  if (target.name === 'suit' && memory.run?.step === 'recall') {
    memory.run.suit = target.value;
    render(false);
    find('[name="suit"]')?.focus({preventScroll:true});
  }
  if (target.id === 'import-file' && target.files?.[0]) {
    const file = target.files[0];
    target.value = '';
    try {
      if (file.size > 5e6) throw new Error('O arquivo de backup deve ter até 5 MB.');
      const backup = parseBackup(JSON.parse(await file.text()));
      if (!backup) throw new Error('Escolha um backup válido do MnemolumeApp ou do Sistema Maior anterior.');
      const imported = backup.state;
      const library = {};
      if (imported.library.major && Object.keys(imported.library.major).length) library.major = imported.library.major;
      if (imported.library.dominic && Object.keys(imported.library.dominic).length) library.dominic = imported.library.dominic;
      if (imported.library.study?.length) {
        const cards = new Map((memory.data.library.study || []).map(item => [item.id,item]));
        imported.library.study.forEach(item => cards.set(item.id,item));
        library.study = [...cards.values()].slice(0,200);
      }
      const placesKept = Boolean(imported.library.places?.length && memory.data.library.places?.length);
      if (imported.library.places?.length && !placesKept) library.places = imported.library.places;
      if (Object.keys(library).length || Object.keys(imported.reviews).length) save({library,reviews:imported.reviews});
      for (let i = 0; i < imported.events.length; i += 250) save({events:imported.events.slice(i,i + 250)});
      const notes = [];
      let textsImported = 0;
      let textsSkippedQuota = 0;
      for (const [id, value] of Object.entries(imported.library.texts || {})) {
        // PV-12: nao enfileirar texto acima da cota do plano; o servidor
        // recusaria com 409 e o item travaria a fila de sincronizacao.
        if (!fitsQuota(id, value.doc)) { textsSkippedQuota++; continue; }
        save({textChange:{id,updated:value.updated,doc:value.doc}});
        if (value.doc) textsImported++;
      }
      if (textsSkippedQuota) notes.push(textsSkippedQuota + ' texto(s) do John Place nao importado(s): limite do plano atual');
      if (imported.legacy && !memory.data.legacy) save({legacy:imported.legacy});
      if (backup.skipped) notes.push(backup.skipped + ' item(ns) inválido(s) ignorado(s)');
      if (placesKept) notes.push('palácio atual preservado');
      setMessage('feedback','Backup importado: ' + imported.events.length + ' sessão(ões), ' + textsImported + ' texto(s) do John Place' + (notes.length ? ' (' + notes.join('; ') + ')' : '') + '.');
    } catch (error) { setMessage('feedback',error.message,true); }
  }
});

document.addEventListener('click', async event => {
  if (event.target.closest('.skip-link')) {
    event.preventDefault();
    find('#content')?.focus();
    return;
  }
  const control = event.target.closest('[data-action]');
  if (!control) return;
  const action = control.dataset.action;
  const value = control.dataset.value;
  const run = memory.run;
  if (action === 'filter') {
    memory.filter = value;
    render(false);
    find('[aria-pressed="true"]')?.focus({preventScroll:true});
  }
  if (action === 'dismiss-plan-notice') { dismissPlanNotice(); announce('Aviso sobre os planos dispensado.'); render(false); }
  if (action === 'terms' || action === 'privacy') modal(legalDialog(action));
  if (action === 'close') find('#modal')?.close();
  if (action === 'reveal' && run?.step === 'flash') {
    run.revealed = true;
    render(false);
    find('[data-action="review-hit"]')?.focus({preventScroll:true});
  }
  if (action === 'review-hit' || action === 'review-miss') rate(action === 'review-hit');
  if (action === 'recall' && run) {
    run.step = run.step === 'study' ? 'flash' : 'recall';
    render(true);
    find('[name="answer"],[name="part0"],[data-action="reveal"]')?.focus({preventScroll:true});
  }
  if (action === 'pick-card' && run?.step === 'recall' && !run.answers.includes(value) && run.answers.length < run.round.items.length) {
    run.answers.push(value);
    render(false);
    find('[data-action="pick-card"]:not(:disabled)')?.focus({preventScroll:true});
  }
  if (action === 'remove-card' && run) {
    run.answers = run.answers.filter(selected => selected !== value);
    render(false);
    find('[data-action="remove-card"], [name="suit"]')?.focus({preventScroll:true});
  }
  if (action === 'repeat' && run) start(run.key,{...run.options,level:levelFor(memory.data.events,run.key)});
  if (action === 'leave') modal(genericDialog('Sair da sessão?','Esta sessão vai terminar sem registrar resultado.','leave-confirm','Sair da sessão','close'));
  if (action === 'leave-confirm') {
    memory.run = null;
    render(true);
  }
  if (action === 'remove-study') {
    save({library:{study:(memory.data.library.study || []).filter(item => item.id !== value)}});
    render(false);
    announce('Cartão removido.');
  }
  if (action === 'logout') await logout();
  if (action === 'logout-discard') {
    find('#modal')?.close();
    await logout(true);
  }
  if (action === 'retry') {
    if (memory.pending.length) await flush({retryBlocked:true});
    else if (memory.user) await activate(memory.user,false);
  }
  if (action === 'export') download();
  if (action === 'import-file') find('#import-file')?.click();
  if (action === 'import-guest') modal(genericDialog('Importar treinos deste aparelho?', 'Suas sessões locais serão adicionadas à conta. Associações locais do mesmo número terão prioridade.', 'sync-guest','Importar treinos','check'));
  if (action === 'sync-guest') {
    find('#modal')?.close();
    const guest = loadGuest();
    const existing = new Set(memory.data.events.map(item => item.id));
    const library = {...guest.library};
    delete library.texts;
    let guestTextsSkippedQuota = 0;
    Object.entries(guest.library.texts || {}).filter(([id,v])=>v.doc && !memory.data.library.texts?.[id]).forEach(([id,v])=>{
      if (!fitsQuota(id, v.doc)) { guestTextsSkippedQuota++; return; }
      const updated=Date.now();save({textChange:{id,updated,doc:{...v.doc,updated}}});
    });
    if (library.study?.length) {
      const cards = new Map((memory.data.library.study || []).map(item => [item.id,item]));
      library.study.forEach(item => cards.set(item.id,item));
      library.study = [...cards.values()].slice(0,200);
    }
    save({library,reviews:guest.reviews});
    guest.events.filter(item => !existing.has(item.id)).forEach(item => save({event:item}));
    setMessage('feedback','Progresso local adicionado à fila de sincronização.' + (guestTextsSkippedQuota ? ' ' + guestTextsSkippedQuota + ' texto(s) do John Place não importado(s): limite do plano atual.' : ''));
  }
  if (action === 'install') await installation.requestInstall();
});
window.addEventListener('online', () => { if (memory.user) void flush({retryBlocked:true}); });
window.addEventListener('hashchange', () => {
  const [page, sub] = parts();
  if (lastPath !== location.hash) {
    if (!lastPath.startsWith('#auth/') || page !== 'auth') {
      memory.authNote = '';
      memory.authError = false;
    }
    if (page === 'auth' && sub === 'login') {
      const note = sessionStorage.getItem('mnemonix_login_notice');
      memory.authNote = note || '';
      memory.authError = false;
      sessionStorage.removeItem('mnemonix_login_notice');
    }
    if (page !== 'treino' || sub !== memory.run?.key) memory.run = null;
    memory.chosen = '';
  }
  lastPath = location.hash;
  trackAnalytics('page_view',{route:Object.hasOwn(titles,page) ? page : 'inicio'});
  render(true);
});
lastPath = location.hash;
render();
void initAnalytics().then(enabled => {
  if (!enabled) return;
  trackAnalytics('page_view',{route:Object.hasOwn(titles,parts()[0]) ? parts()[0] : 'inicio'});
  if (!find('form:focus-within') && !find('dialog[open]')) render(false);
});
request('auth').then(result => {
  memory.registration = result.registration;
  if (result.user) void activate(result.user);
  else if (parts()[1] === 'signup' && !find('form:focus-within') && !find('dialog[open]')) render(false);
}).catch(error => {
  if (error.status === 503) {
    memory.registration = false;
    if (parts()[1] === 'signup' && !find('form:focus-within') && !find('dialog[open]')) render(false);
  }
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js', {updateViaCache:'none'}).catch(() => {});
