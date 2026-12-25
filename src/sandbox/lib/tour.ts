import { driver } from 'driver.js';
import 'driver.js/dist/driver.css';

/**
 * Gentle, opt-in guided walkthrough for the Benchmate browser sandbox.
 * Never blocks the page on load: only runs when the user clicks "Guide" or
 * chooses it from the three-dots menu.
 */
export function startSandboxTour(): void {
  const tour = driver({
    showProgress: true,
    animate: true,
    allowClose: true,
    overlayOpacity: 0.45,
    nextBtnText: 'Next',
    prevBtnText: 'Back',
    doneBtnText: 'Done',
    steps: [
      {
        element: '[data-tour="video-grid"]',
        popover: {
          title: '1. Pick a lecture to play',
          description: 'Choose any short lesson in English, Hindi, or Tamil. Audio stays on so Benchmate can listen along.',
          side: 'top',
          align: 'center',
        },
      },
      {
        element: '[data-tour="extensions-menu"]',
        popover: {
          title: '2. Extensions menu',
          description: 'Just like real Chrome, Benchmate is installed in your Extensions menu and pinned right next to it.',
          side: 'bottom',
          align: 'end',
        },
      },
      {
        element: '[data-testid="extension-button"]',
        popover: {
          title: '3. Open Benchmate side panel',
          description: 'Click here to open the live side panel. Press Start Listening (or Try Demo Session) while the video plays.',
          side: 'bottom',
          align: 'end',
        },
      },
      {
        element: '[data-tour="workspace-tab"]',
        popover: {
          title: '4. Switch to Benchmate Workspace',
          description: 'Open this tab anytime to read structured notes, practice quizzes, generate Anki cards, explore the graph, or listen to an audio recap.',
          side: 'bottom',
          align: 'start',
        },
      },
    ],
  });

  tour.drive();
}
