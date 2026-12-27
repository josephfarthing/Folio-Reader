import type { FontFamilyId, FontSizeId, MarginPreset, SpacingPreset } from '../types';

export interface TutorialStep {
  id: 'welcome' | 'typography' | 'books' | 'pages' | 'bookmarks' | 'ready';
  title: string;
  body: string;
  controlNote: string;
  interactiveKind?: 'typography' | 'book-source' | 'summary';
}

export interface WizardTypographyPreset {
  id: 'classic-book' | 'crisp-sans' | 'large-print' | 'night-ink';
  name: string;
  summary: string;
  sample: string;
  fontFamilyId: FontFamilyId;
  fontSizeId: FontSizeId;
  marginPreset: MarginPreset;
  spacingPreset: SpacingPreset;
  darkMode: boolean;
}

export type WizardBookSourceId = 'gutenberg' | 'opds' | 'usb' | 'builtin';

export interface WizardBookSourceOption {
  id: WizardBookSourceId;
  label: string;
  badge: string;
  detail: string;
  launchLabel: string;
}

export const WIZARD_TYPOGRAPHY_PRESETS: WizardTypographyPreset[] = [
  {
    id: 'classic-book',
    name: 'Classic Book',
    summary: 'DejaVu Serif · Large · Light',
    sample: 'Call me Ishmael. Some years ago — never mind how long precisely...',
    fontFamilyId: 'dejavu-serif',
    fontSizeId: 'large',
    marginPreset: 'normal',
    spacingPreset: 'normal',
    darkMode: false,
  },
  {
    id: 'crisp-sans',
    name: 'Crisp Sans',
    summary: 'DejaVu Sans · Medium · Light',
    sample: 'It is a truth universally acknowledged, that a single man in possession...',
    fontFamilyId: 'dejavu-sans',
    fontSizeId: 'medium',
    marginPreset: 'normal',
    spacingPreset: 'normal',
    darkMode: false,
  },
  {
    id: 'large-print',
    name: 'Large & Clear',
    summary: 'Neva Serif Bold · X-Lrg · Relaxed',
    sample: 'In a hole in the ground there lived a hobbit. Not a nasty, dirty hole...',
    fontFamilyId: 'neva-serif-bold',
    fontSizeId: 'xlarge',
    marginPreset: 'compact',
    spacingPreset: 'relaxed',
    darkMode: false,
  },
  {
    id: 'night-ink',
    name: 'Night Ink',
    summary: 'Book Slab · Large · Dark Mode',
    sample: 'It was a bright cold day in April, and the clocks were striking thirteen...',
    fontFamilyId: 'book-slab',
    fontSizeId: 'large',
    marginPreset: 'normal',
    spacingPreset: 'normal',
    darkMode: true,
  },
];

export const WIZARD_BOOK_SOURCES: WizardBookSourceOption[] = [
  {
    id: 'gutenberg',
    label: 'Free Classics (Wi-Fi)',
    badge: 'Wi-Fi',
    detail: 'Browse 70,000+ free books from Project Gutenberg & Standard Ebooks.',
    launchLabel: 'Open Store',
  },
  {
    id: 'opds',
    label: 'Calibre / OPDS Server',
    badge: 'Sync',
    detail: 'Connect wirelessly to Calibre, Standard Ebooks Patrons, or custom OPDS.',
    launchLabel: 'Set Up OPDS',
  },
  {
    id: 'usb',
    label: 'Copy via USB Disk',
    badge: 'USB',
    detail: 'Reboot to Data Disk and copy .epub, .pdb, .txt, or .xtc into books/.',
    launchLabel: 'Open Library',
  },
  {
    id: 'builtin',
    label: 'Read Built-in Classics',
    badge: 'Ready',
    detail: 'Start immediately with the curated books already bundled in Folio.',
    launchLabel: 'Start Reading',
  },
];

export const TUTORIAL_STEPS: TutorialStep[] = [
  {
    id: 'welcome',
    title: 'Welcome to Folio',
    body: 'Let’s set up your Playdate e-reader in a moment: pick a reading typeface, choose how you add books, and learn the core controls.',
    controlNote: 'Native EPUB · 4Hz Idle · Quick Setup',
  },
  {
    id: 'typography',
    title: 'Choose Reading Style',
    body: 'Press [U/D] to preview 4 curated styles live. You can fine-tune 12 built-in fonts, margins & spacing anytime in [Menu] -> Typography.',
    controlNote: '[U/D] Try Style · [A/Right] Keep & Next',
    interactiveKind: 'typography',
  },
  {
    id: 'books',
    title: 'How Will You Add Books?',
    body: 'Choose how you’d like to fill your library. All catalogues remain available anytime under the Get Books tab.',
    controlNote: '[U/D] Pick Source · [A/Right] Next',
    interactiveKind: 'book-source',
  },
  {
    id: 'pages',
    title: 'Turning Pages & Crank',
    body: 'Press [A] or [Down] for the next page, and [B] or [Up] to go back. Rotate [Crank] for smooth, gapless scrolling between pages.',
    controlNote: '[A]/[Down] Next · [Crank] Scroll',
  },
  {
    id: 'bookmarks',
    title: 'Bookmarks & Navigation',
    body: 'Hold [B] to drop a bookmark ribbon. Tap [Left] for Chapters & Search, hold [Left]+[Crank] to Skim, or tap [Right] for footnotes.',
    controlNote: 'Hold [B] Mark · [Left] Chapters · [Right] Notes',
  },
  {
    id: 'ready',
    title: 'You’re All Set!',
    body: 'Use [L/R] to switch tabs, [U/D] or [Crank] to browse, [Up] for Search & Sort, or hold [A] on any book for options.',
    controlNote: '[A] Finish · [Left] Back',
    interactiveKind: 'summary',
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
