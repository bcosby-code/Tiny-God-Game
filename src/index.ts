/**
 * App Entry Point (`src/index.ts`)
 * --------------------------------
 * Bootstraps XR Blocks (`xb.init`), configures WebXR hand tracking, gesture
 * recognition, spatial reticles, and desktop simulator options, then mounts
 * `TinyWorldScene` into the live XR/3D scene.
 */
import * as xb from 'xrblocks';
import {TinyWorldScene} from './TinyWorldScene';

document.addEventListener('DOMContentLoaded', () => {
  const options = new xb.Options();
  options.setAppTitle('Tiny World');
  options.setAppDescription(
    'A miniature island floating on your table. Pinch & pull terrain, spread fingers for rain, and cup hands to shield villagers from storms.',
  );

  // Enable WebXR hands, gesture recognition (spread fingers), and spatial reticles
  options.enableHands();
  options.enableGestures();
  options.enableReticles();
  options.hands.visualization = true;
  options.gestures.setGestureEnabled('spread', true);
  options.reticles.enabled = true;
  options.xrButton.showEnterSimulatorButton = true;

  // Allow ?autostart=1 to launch directly into the live 3D tabletop simulator
  const params = new URLSearchParams(window.location.search);
  if (params.get('autostart') === '1') {
    options.xrButton.alwaysAutostartSimulator = true;
  }

  xb.add(new TinyWorldScene());
  void xb.init(options);
});
