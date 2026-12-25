import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const app = readFileSync(new URL('../public/assets/app.js', import.meta.url), 'utf8');
const place = readFileSync(new URL('../public/assets/place.js', import.meta.url), 'utf8');

test('sessao lenta nao apaga John Place aberto em "Estou pronto"', () => {
  // A fase de leitura nao tem formulario; a guarda antiga (form/recall/dialog)
  // deixava a ativacao da conta re-renderizar e sumir com o treino em curso,
  // reproduzido em Chrome headless com /api/auth e /api/data atrasados.
  assert.match(app, /const placeInProgress = \(\) => parts\(\)\[0\] === 'treino' && parts\(\)\[1\] === 'john-place' && Boolean\(find\('#place-stage'\)\);/);
  assert.match(app, /if \(rerender && !placeInProgress\(\)\) render\(false\);/);
  assert.match(app, /!memory\.run && !placeInProgress\(\) && !find\('form:focus-within'\)/);
  // Texto criado durante o carregamento e preservado nos dados da conta.
  assert.match(app, /const guestTexts = placeInProgress\(\) \? \{\.\.\.\(memory\.data\.library\?\.texts \|\| \{\}\)\} : \{\};/);
  assert.match(app, /keepGuestTexts\(\);/);
});

test('cancelar sintese de voz nunca bloqueia o clique de avancar', () => {
  assert.match(place, /try\{speechSynthesis\.cancel\(\);\}catch\{\}/);
});

test('montagem do recall nao sonda Recognition.available (crash headless M142)', () => {
  const voice = readFileSync(new URL('../public/assets/place-voice.js', import.meta.url), 'utf8');
  assert.doesNotMatch(voice, /Recognition\.available\s*\(/);
  assert.match(voice, /localWrap\.hidden=true;local\.checked=false;/);
});
