import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mulberry32, rand01 } from './prng';
import {
  evaluateFrameState,
  findBeatAtTime,
  getTotalFrames,
  remapCaseToDuration,
} from './timeline';
import { CaseDefinition } from './types';

const cooperPath = path.resolve(process.cwd(), 'src/cases/db-cooper-1971.json');
const cooperCase = JSON.parse(fs.readFileSync(cooperPath, 'utf8')) as CaseDefinition;

test('mulberry32 and rand01 are strictly deterministic across repeated calls', () => {
  const a = mulberry32(19711124);
  const b = mulberry32(19711124);
  for (let i = 0; i < 20; i++) {
    assert.equal(a(), b());
  }
  assert.equal(rand01(420, 91), rand01(420, 91));
  assert.notEqual(rand01(420, 91), rand01(421, 91));
});

test('db-cooper-1971.json contains the exact 7 literal Spanish narration beats', () => {
  assert.equal(cooperCase.beats.length, 7);
  assert.equal(cooperCase.fps, 60);
  assert.equal(getTotalFrames(cooperCase), 3660);

  const expectedNarration = [
    'Noviembre de mil novecientos setenta y uno. Todo comenzó aquí.',
    'Un desconocido en traje oscuro abordó el vuelo trescientos cinco de Portland a Seattle… y le entregó una nota mortal a la azafata.',
    'Dentro de su maletín había cables rojos. Exigió doscientos mil dólares en efectivo y cuatro paracaídas… o haría volar el avión entero.',
    'Tras recibir el dinero, liberó a los pasajeros, ordenó despegar rumbo a Reno… y en plena tormenta nocturna, abrió la escalera trasera y saltó al vacío.',
    'La búsqueda fue masiva, pero se lo tragó la noche. Nueve años después, en el río Columbia…',
    '...aparecieron cinco mil ochocientos dólares enterrados en la arena. Eran los billetes del rescate… pero ni rastro del cuerpo ni del resto del botín.',
    'Tras cuarenta y cinco años, el FBI cerró la investigación activa. El único secuestro aéreo de Estados Unidos que sigue siendo… un misterio intacto.',
  ];

  cooperCase.beats.forEach((beat, idx) => {
    assert.equal(beat.narration, expectedNarration[idx]);
  });
});

test('evaluateFrameState is a pure function of frameIndex and transitions cleanly across all beats', () => {
  const f10a = evaluateFrameState(cooperCase, 10, 1.0);
  const f10b = evaluateFrameState(cooperCase, 10, 1.0);
  assert.deepEqual(f10a, f10b);

  // Beat 1: YEAR_CARD with warm flash & dimmed board
  assert.equal(f10a.beat.tag, 'YEAR_CARD');
  assert.ok(f10a.dimFactor > 0.5);
  assert.ok(f10a.warmFlash > 0);

  // Beat 3 start: whip-pan motion blur vector active
  const whipFrame = evaluateFrameState(cooperCase, Math.round(14.12 * 60), 1.0);
  assert.equal(whipFrame.beat.tag, 'DOC_FOCUS');
  assert.equal(whipFrame.camera.isWhipPan, true);

  // Beat 4 middle: sepia VINTAGE_2D_INSERT active
  const vintageFrame = evaluateFrameState(cooperCase, Math.round(29 * 60), 1.0);
  assert.equal(vintageFrame.beat.tag, 'VINTAGE_2D_INSERT');
  assert.equal(vintageFrame.vintageActive, true);
  assert.equal(vintageFrame.irisRadiusNorm, null);

  // Beat 5 early: INTERTITLE active
  const interFrame = evaluateFrameState(cooperCase, Math.round(36.5 * 60), 1.0);
  assert.equal(interFrame.beat.tag, 'INTERTITLE');
  assert.ok(interFrame.intertitleAlpha > 0.9);

  // Beat 6 stamp impact triggers deterministic camera shake
  const stampFrame = evaluateFrameState(cooperCase, Math.round(49.98 * 60), 1.0);
  assert.ok(Math.hypot(stampFrame.camera.shakeX, stampFrame.camera.shakeY) > 0);

  // Beat 7 closing sequence: NETWORK_REVEAL -> closing pin -> THESIS -> TITLE_GLITCH
  const networkFrame = evaluateFrameState(cooperCase, Math.round(53.5 * 60), 1.0);
  assert.equal(networkFrame.beat.tag, 'NETWORK_REVEAL');
  assert.ok(networkFrame.camera.zoom < 0.6);

  const thesisFrame = evaluateFrameState(cooperCase, Math.round(56.5 * 60), 1.0);
  assert.equal(thesisFrame.thesisPhase.active, true);
  assert.equal(thesisFrame.camera.shadowFreeze, true);

  const glitchFrame = evaluateFrameState(cooperCase, Math.round(59.2 * 60), 1.0);
  assert.equal(glitchFrame.glitchPhase.active, true);
  assert.equal(glitchFrame.glitchPhase.titleAlpha, 1);
});

test('camera never stands still between consecutive frames and respects boardScale slider', () => {
  const a = evaluateFrameState(cooperCase, 600, 1.0);
  const b = evaluateFrameState(cooperCase, 660, 1.0);
  const delta = Math.hypot(b.camera.x - a.camera.x, b.camera.y - a.camera.y) + Math.abs(b.camera.zoom - a.camera.zoom);
  assert.ok(delta > 0.001, 'Camera must remain in continuous motion');

  const scaled = evaluateFrameState(cooperCase, 600, 1.3);
  assert.ok(Math.abs(scaled.camera.zoom - a.camera.zoom * 1.3) < 1e-6);
});

test('remapCaseToDuration proportionally syncs beats and events to uploaded audio duration', () => {
  const remapped = remapCaseToDuration(cooperCase, 45);
  assert.equal(remapped.durationSec, 46.5);
  assert.equal(remapped.beats[0].startSec, 0);
  assert.ok(Math.abs(remapped.beats[6].endSec - 46.5) < 0.05);
  assert.equal(findBeatAtTime(remapped, 0.5).index, 1);
});
