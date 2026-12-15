import {
  clamp,
  easeInOutCubic,
  easeInOutSine,
  easeOutCubic,
  lerp,
  rand01,
} from './prng';
import {
  BeatDefinition,
  CameraState,
  CaseDefinition,
  EvaluatedFrameState,
} from './types';

export function getTotalFrames(caseData: CaseDefinition): number {
  return Math.max(1, Math.round(caseData.durationSec * caseData.fps));
}

export function findBeatAtTime(caseData: CaseDefinition, timeSec: number): BeatDefinition {
  const beats = caseData.beats;
  for (let i = 0; i < beats.length; i++) {
    if (timeSec >= beats[i].startSec && timeSec < beats[i].endSec) {
      return beats[i];
    }
  }
  return beats[beats.length - 1];
}

export function getActiveSubtitleWord(beat: BeatDefinition, timeSec: number): string | null {
  const words = beat.narration
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return null;

  const beatDur = Math.max(0.2, beat.endSec - beat.startSec);
  // Leave a subtle 0.25s breath at the end of the beat
  const speakWindow = Math.max(0.2, beatDur - 0.25);
  const rel = timeSec - beat.startSec;
  if (rel < 0.08 || rel > speakWindow) return null;

  // Weight word durations slightly by character length so longer Spanish words hold naturally
  const weights = words.map((w) => Math.max(2.5, w.replace(/[.,…:;!?¿¡]/g, '').length));
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  const targetWeight = (rel / speakWindow) * totalWeight;

  let acc = 0;
  for (let i = 0; i < words.length; i++) {
    acc += weights[i];
    if (targetWeight <= acc) {
      return words[i].replace(/^[¿¡"]+|[.,…:;!?"»«]+$/g, '').toUpperCase();
    }
  }
  return words[words.length - 1].replace(/[.,…:;!?"»«]+$/g, '').toUpperCase();
}

export function computeStampShake(
  caseData: CaseDefinition,
  timeSec: number,
  frameIndex: number
): { shakeX: number; shakeY: number } {
  let shakeX = 0;
  let shakeY = 0;
  for (const ev of caseData.events) {
    if (ev.do !== 'stamp') continue;
    // Slam hits peak impact ~0.07s after event start (4 frames at 60fps), shakes for ~0.12s
    const dt = timeSec - (ev.t + 0.065);
    if (dt >= 0 && dt < 0.14) {
      const decay = 1 - dt / 0.14;
      const mag = 11 * decay * decay;
      shakeX += (rand01(frameIndex, 91) * 2 - 1) * mag;
      shakeY += (rand01(frameIndex, 137) * 2 - 1) * mag;
    }
  }
  return { shakeX, shakeY };
}

export function evaluateCameraAtTime(
  caseData: CaseDefinition,
  timeSec: number,
  frameIndex: number,
  boardScale: number
): CameraState {
  const beats = caseData.beats;
  const beat = findBeatAtTime(caseData, timeSec);
  const beatIdx = beats.indexOf(beat);
  const prevBeat = beatIdx > 0 ? beats[beatIdx - 1] : null;

  const beatDur = Math.max(0.1, beat.endSec - beat.startSec);
  const localT = clamp((timeSec - beat.startSec) / beatDur, 0, 1);

  const startTarget = beat.cameraTarget;
  const endTarget = beat.cameraEndTarget ?? beat.cameraTarget;
  const startZoom = beat.cameraZoom;
  // Continuous push-in of +6% if no explicit end zoom is defined
  const endZoom = beat.cameraEndZoom ?? beat.cameraZoom * 1.06;

  // Base steady motion inside the beat (camera never stops)
  const holdEase = easeInOutSine(localT);
  let camX = lerp(startTarget[0], endTarget[0], holdEase);
  let camY = lerp(startTarget[1], endTarget[1], holdEase);
  let camZoom = lerp(startZoom, endZoom, holdEase);

  let blurDx = 0;
  let blurDy = 0;
  let isWhipPan = false;

  // Apply transition from previous beat's end pose
  if (prevBeat && beat.cameraTransition !== 'cut') {
    const prevEndTarget = prevBeat.cameraEndTarget ?? prevBeat.cameraTarget;
    const prevEndZoom = prevBeat.cameraEndZoom ?? prevBeat.cameraZoom * 1.06;
    const defaultTransDur =
      beat.cameraTransition === 'whip'
        ? 0.24
        : beat.cameraTransition === 'pullout'
          ? 2.8
          : 0.75;
    const transDur = beat.transitionDurationSec ?? defaultTransDur;
    const elapsed = timeSec - beat.startSec;

    if (elapsed < transDur) {
      const u = clamp(elapsed / transDur, 0, 1);
      if (beat.cameraTransition === 'whip') {
        const e = easeInOutCubic(u);
        camX = lerp(prevEndTarget[0], startTarget[0], e);
        camY = lerp(prevEndTarget[1], startTarget[1], e);
        // Dip zoom slightly mid-whip for cinematic parallax sweep
        const midDip = Math.sin(Math.PI * u) * 0.14;
        camZoom = lerp(prevEndZoom, startZoom, e) * (1 - midDip);

        // Derivative of easeInOutCubic peaks at u = 0.5
        const speedFactor = u < 0.5 ? 12 * u * u : 12 * (1 - u) * (1 - u);
        blurDx = (startTarget[0] - prevEndTarget[0]) * speedFactor * 0.022;
        blurDy = (startTarget[1] - prevEndTarget[1]) * speedFactor * 0.022;
        isWhipPan = speedFactor > 0.25;
      } else if (beat.cameraTransition === 'pullout') {
        const e = easeOutCubic(u);
        camX = lerp(prevEndTarget[0], startTarget[0], e);
        camY = lerp(prevEndTarget[1], startTarget[1], e);
        camZoom = lerp(prevEndZoom, startZoom, e);
      } else {
        // Smooth glide along strings
        const e = easeInOutSine(u);
        camX = lerp(prevEndTarget[0], camX, e);
        camY = lerp(prevEndTarget[1], camY, e);
        camZoom = lerp(prevEndZoom, camZoom, e);
      }
    }
  }

  // Subtle organic camera drift (10-22px) and slight ±0.45° rotation so the frame breathes
  const driftX = Math.sin(timeSec * 0.42 + caseData.seed * 0.01) * 14;
  const driftY = Math.cos(timeSec * 0.35 + caseData.seed * 0.02) * 11;
  const rotDeg = Math.sin(timeSec * 0.27) * 0.42;

  const { shakeX, shakeY } = computeStampShake(caseData, timeSec, frameIndex);

  // Desk lamp smoothly trails the active camera focus (lags slightly like an investigator moving a lamp)
  const lampTime = Math.max(0, timeSec - 0.55);
  const lampBeat = findBeatAtTime(caseData, lampTime);
  const lampBeatDur = Math.max(0.1, lampBeat.endSec - lampBeat.startSec);
  const lampT = easeInOutSine(clamp((lampTime - lampBeat.startSec) / lampBeatDur, 0, 1));
  const lampTargetEnd = lampBeat.cameraEndTarget ?? lampBeat.cameraTarget;
  const lampX =
    lerp(lampBeat.cameraTarget[0], lampTargetEnd[0], lampT) +
    Math.sin(timeSec * 0.33) * 140;
  const lampY =
    lerp(lampBeat.cameraTarget[1], lampTargetEnd[1], lampT) +
    Math.cos(timeSec * 0.29) * 120;

  // Closing pin freezes the sweeping shadow band (House Touch #3)
  let shadowFreeze = false;
  if (beat.thesis) {
    const rel = timeSec - beat.startSec;
    if (rel >= beat.thesis.closingPinOffset) {
      shadowFreeze = true;
    }
  }

  // Apply user's boardScale slider (0.8x to 1.4x) cleanly to board zoom
  const scaledZoom = camZoom * clamp(boardScale, 0.8, 1.4);

  return {
    x: camX + driftX,
    y: camY + driftY,
    zoom: scaledZoom,
    rotDeg,
    shakeX,
    shakeY,
    blurDx,
    blurDy,
    isWhipPan,
    lampX,
    lampY,
    shadowFreeze,
  };
}

export function evaluateFrameState(
  caseData: CaseDefinition,
  frameIndex: number,
  boardScale: number
): EvaluatedFrameState {
  const totalFrames = getTotalFrames(caseData);
  const clampedFrame = clamp(Math.floor(frameIndex), 0, totalFrames - 1);
  const timeSec = clampedFrame / caseData.fps;
  const beat = findBeatAtTime(caseData, timeSec);
  const beatDur = Math.max(0.1, beat.endSec - beat.startSec);
  const beatRel = timeSec - beat.startSec;
  const beatProgress = clamp(beatRel / beatDur, 0, 1);

  const camera = evaluateCameraAtTime(caseData, timeSec, clampedFrame, boardScale);
  const activeSubtitleWord = getActiveSubtitleWord(beat, timeSec);

  // Dimming & Warm Flash
  let dimFactor = 0;
  let warmFlash = 0;

  if (beat.tag === 'YEAR_CARD') {
    dimFactor = 0.62;
    // Warm flash decays over 0.35s (~21 frames at 60fps) on cut-in
    warmFlash = clamp(1 - beatRel / 0.38, 0, 1);
    warmFlash = warmFlash * warmFlash;
    // Gently brighten as we exit YEAR_CARD
    if (beatRel > beatDur - 0.45) {
      const fadeOut = clamp((beatRel - (beatDur - 0.45)) / 0.45, 0, 1);
      dimFactor = lerp(0.62, 0.08, easeInOutSine(fadeOut));
    }
  }

  // Vintage 2D Insert with Iris Wipe (in & out)
  let irisRadiusNorm: number | null = null;
  let vintageActive = false;
  let vintageProgress = 0;

  if (beat.tag === 'VINTAGE_2D_INSERT' && beat.vintageInsert) {
    const irisDur = beat.vintageInsert.irisDurationSec ?? 0.42; // 25 frames each half
    if (beatRel < irisDur) {
      // Closing iris over the evidence board
      const u = beatRel / irisDur;
      irisRadiusNorm = 1 - easeInOutCubic(u);
      vintageActive = false;
    } else if (beatRel < irisDur * 2) {
      // Opening iris onto the sepia 2D scene
      const u = (beatRel - irisDur) / irisDur;
      irisRadiusNorm = easeOutCubic(u);
      vintageActive = true;
    } else if (beatRel > beatDur - irisDur * 2 && beatRel <= beatDur - irisDur) {
      // Closing iris on the sepia scene
      const u = (beatRel - (beatDur - irisDur * 2)) / irisDur;
      irisRadiusNorm = 1 - easeInOutCubic(u);
      vintageActive = true;
    } else if (beatRel > beatDur - irisDur) {
      // Opening iris back onto the evidence board
      const u = (beatRel - (beatDur - irisDur)) / irisDur;
      irisRadiusNorm = easeOutCubic(u);
      vintageActive = false;
    } else {
      vintageActive = true;
    }

    const innerStart = irisDur;
    const innerEnd = Math.max(innerStart + 0.5, beatDur - irisDur);
    vintageProgress = clamp((beatRel - innerStart) / (innerEnd - innerStart), 0, 1);
  }

  // Intertitle alpha (appears for first ~58% of Beat 5, then irises/fades to Columbia River map)
  let intertitleAlpha = 0;
  if (beat.tag === 'INTERTITLE' && beat.intertitle) {
    const cardEnd = beatDur * 0.56;
    if (beatRel < cardEnd) {
      const fadeIn = clamp(beatRel / 0.25, 0, 1);
      const fadeOut = clamp((cardEnd - beatRel) / 0.32, 0, 1);
      intertitleAlpha = Math.min(fadeIn, fadeOut);
    }
  }

  // NETWORK_REVEAL -> Closing Pin -> THESIS -> TITLE_GLITCH
  const thesisPhase = {
    active: false,
    strikeProgress: 0,
    wordProgress: 0,
    dotAlpha: 0,
    closingPinProgress: 0,
  };
  const glitchPhase = {
    active: false,
    glitchIntensity: 0,
    titleAlpha: 0,
    fadeOutAlpha: 0,
  };

  if (beat.thesis) {
    const th = beat.thesis;
    // Closing pin slams right before thesis
    if (beatRel >= th.closingPinOffset) {
      thesisPhase.closingPinProgress = clamp((beatRel - th.closingPinOffset) / 0.24, 0, 1);
    }

    if (beatRel >= th.thesisStartOffset && beatRel < th.glitchStartOffset) {
      thesisPhase.active = true;
      const thElapsed = beatRel - th.thesisStartOffset;
      const thDur = Math.max(0.5, th.glitchStartOffset - th.thesisStartOffset);
      dimFactor = lerp(0, 0.72, clamp(thElapsed / 0.35, 0, 1));
      thesisPhase.strikeProgress = clamp((thElapsed - 0.32) / 0.22, 0, 1);
      thesisPhase.wordProgress = clamp((thElapsed - 0.7) / (thDur * 0.48), 0, 1);
      thesisPhase.dotAlpha = clamp((thElapsed - (thDur * 0.72)) / 0.16, 0, 1);
    } else if (beatRel >= th.glitchStartOffset) {
      glitchPhase.active = true;
      dimFactor = 0.78;
      const gElapsed = beatRel - th.glitchStartOffset;
      const gDur = Math.max(0.5, beatDur - th.glitchStartOffset);
      // 5-6 frame (~0.12s) digital glitch burst, then resolves cleanly to red serif title
      if (gElapsed < 0.14) {
        glitchPhase.glitchIntensity = 1 - gElapsed / 0.14;
        glitchPhase.titleAlpha = gElapsed > 0.05 ? 0.85 : 0.3;
      } else {
        glitchPhase.glitchIntensity = 0;
        glitchPhase.titleAlpha = 1;
      }
      // Smooth fade to black over final 0.55s
      if (gElapsed > gDur - 0.55) {
        glitchPhase.fadeOutAlpha = clamp((gElapsed - (gDur - 0.55)) / 0.55, 0, 1);
      }
    }
  }

  return {
    frameIndex: clampedFrame,
    timeSec,
    beat,
    beatProgress,
    camera,
    activeSubtitleWord,
    dimFactor,
    warmFlash,
    irisRadiusNorm,
    vintageActive,
    vintageProgress,
    intertitleAlpha,
    thesisPhase,
    glitchPhase,
  };
}

/**
 * Proportionally remaps every beat and event timestamp to fit an uploaded MP3/WAV audio duration
 * (preserving 1.5s tail for the closing title card, per GEMINI_NEON_SKILL.md Stage 4).
 */
export function remapCaseToDuration(
  baseCase: CaseDefinition,
  audioDurationSec: number
): CaseDefinition {
  const safeAudio = clamp(audioDurationSec, 10, 600);
  const newDuration = Number((safeAudio + 1.5).toFixed(2));
  const scale = newDuration / baseCase.durationSec;

  return {
    ...baseCase,
    durationSec: newDuration,
    beats: baseCase.beats.map((b) => ({
      ...b,
      startSec: Number((b.startSec * scale).toFixed(3)),
      endSec: Number((b.endSec * scale).toFixed(3)),
      cameraKeyframes: b.cameraKeyframes?.map((kf) => ({
        ...kf,
        offsetSec: Number((kf.offsetSec * scale).toFixed(3)),
      })),
      thesis: b.thesis
        ? {
            ...b.thesis,
            closingPinOffset: Number((b.thesis.closingPinOffset * scale).toFixed(3)),
            thesisStartOffset: Number((b.thesis.thesisStartOffset * scale).toFixed(3)),
            glitchStartOffset: Number((b.thesis.glitchStartOffset * scale).toFixed(3)),
          }
        : undefined,
    })),
    events: baseCase.events.map((ev) => ({
      ...ev,
      t: Number((ev.t * scale).toFixed(3)),
    })),
  };
}
