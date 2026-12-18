export interface TutorialStep {
  id: 'welcome' | 'pages' | 'bookmarks' | 'shelves' | 'typography' | 'books';
  title: string;
  body: string;
  controlNote: string;
}

export const TUTORIAL_STEPS: TutorialStep[] = [
  {
    id: 'welcome',
    title: 'Welcome to Folio',
    body: 'Read DRM-free EPUB and TXT books natively on Playdate’s 1-bit screen. Static pages step down to 4Hz idle for multi-day battery life.',
    controlNote: 'Native EPUB · 4Hz Idle',
  },
  {
    id: 'pages',
    title: 'Turning Pages',
    body: 'Press [A] or [Down] for the next page, and [B] or [Up] to go back. Rotate the Crank for smooth, gapless scrolling between pages.',
    controlNote: '[A]/[Down] Next · Crank Scroll',
  },
  {
    id: 'bookmarks',
    title: 'Bookmarks & Skim',
    body: 'Hold [B] for half a second to drop or remove a bookmark ribbon. Tap [Left] for Chapters & Bookmarks, or hold [Left] + Crank to Fast Skim.',
    controlNote: 'Hold [B] Mark · Hold [Left]+Crank',
  },
  {
    id: 'shelves',
    title: 'Library & Options',
    body: 'Press [L/R] in the Library to switch Reading, All Books, and folders. Hold [A] on any title for Options (Finished, Reset, Shelf), or Menu to Sort.',
    controlNote: '[L/R] Tabs · Hold [A] Options',
  },
  {
    id: 'typography',
    title: 'Fonts & Display',
    body: 'Press Menu and choose Typography for 5 built-in fonts (24–46 px), margins, line spacing, hyphenation, Large HUD, and Dark Mode.',
    controlNote: 'Menu -> Typography',
  },
  {
    id: 'books',
    title: 'Adding Your Books',
    body: 'Connect via USB, reboot to Data Disk (Settings -> System), and copy DRM-free .epub, .txt, .pdb, or .xtc files into Data/<folio>/books/.',
    controlNote: 'Data/<folio>/books/',
  },
];

export interface TutorialStepResult {
  nextStep: number;
  completed: boolean;
}

export function stepTutorial(
  currentStep: number,
  delta: number,
  totalSteps: number = TUTORIAL_STEPS.length
): TutorialStepResult {
  if (totalSteps <= 0) {
    return { nextStep: 0, completed: true };
  }
  if (delta > 0 && currentStep >= totalSteps - 1) {
    return { nextStep: totalSteps - 1, completed: true };
  }
  const clamped = Math.max(0, Math.min(totalSteps - 1, currentStep + delta));
  return { nextStep: clamped, completed: false };
}
