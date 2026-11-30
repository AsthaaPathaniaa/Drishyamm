import {
  Compass, PlayCircle, BellRing, BrainCircuit, TextSearch, Wrench, UserRound,
  Rocket, Home, Cctv, Tv, History, Map as MapIcon, ScrollText, ScanFace, Users, ShieldAlert, Car,
  Activity, Rss, MessageCircleQuestion, Upload, FolderOpen, FileBarChart, Camera, HeartPulse,
  UsersRound, Settings, Sparkles, Mail,
} from 'lucide-react';

// Shared look and structure of the help pages: the icon of each topic and
// guide section, how the full guide is grouped, and which account feature a
// guide section needs (same keys as the sidebar, core/nav/entitlements.js).

export const TOPIC_ICON = {
  start: Compass, watch: PlayCircle, alerts: BellRing, smart: BrainCircuit,
  investigate: TextSearch, setup: Wrench, account: UserRound,
};

export const SECTION_ICON = {
  introduction: Compass, 'quick-start': Rocket, home: Home, 'live-view': Cctv, 'video-wall': Tv,
  recordings: History, map: MapIcon, alerts: BellRing, 'activity-history': ScrollText,
  people: ScanFace, counting: Users, safety: ShieldAlert, 'number-plates': Car, staff: Activity,
  detections: Rss, 'smart-search': TextSearch, ask: MessageCircleQuestion, imports: Upload,
  cases: FolderOpen, reports: FileBarChart, cameras: Camera, 'camera-status': HeartPulse,
  team: UsersRound, settings: Settings, account: UserRound, plans: Sparkles, support: Mail,
};

/** The full guide, grouped like the app's menu. Order = reading order. */
export const GUIDE_GROUPS = [
  { label: 'Start here',          ids: ['introduction', 'quick-start'] },
  { label: 'Everyday use',        ids: ['home', 'live-view', 'video-wall', 'recordings', 'map', 'alerts', 'activity-history'] },
  { label: 'Smart features',      ids: ['people', 'counting', 'safety', 'number-plates', 'staff', 'detections'] },
  { label: 'Investigation tools', ids: ['smart-search', 'ask', 'imports', 'cases', 'reports'] },
  { label: 'Setup',               ids: ['cameras', 'camera-status', 'team', 'settings', 'account'] },
  // Contact (`support`) is its own page (ContactView), not part of the reading order.
  { label: 'Plans',               ids: ['plans'] },
];

export const GUIDE_ORDER = GUIDE_GROUPS.flatMap((g) => g.ids);

// A section is shown when the account has ANY of these features.
const SECTION_FEATURES = {
  'video-wall': ['monitor_wall'],
  recordings: ['playback', 'cloud_recordings'],
  map: ['map'],
  alerts: ['alerts'],
  'activity-history': ['event_log'],
  people: ['face_watchlist', 'face_detection', 'person_search', 'person_tracker', 'journey_map'],
  counting: ['headcount'],
  safety: ['restricted_zone', 'weapon', 'fire', 'aggression'],
  'number-plates': ['anpr'],
  staff: ['activity'],
  detections: ['ai_feed'],
  'smart-search': ['investigate_search'],
  ask: ['investigate_ask'],
  imports: ['investigate_search', 'investigate_audio'],
  cases: ['investigate_cases', 'evidence_export'],
  reports: ['reports'],
  cameras: ['camera_setup'],
  'camera-status': ['camera_health'],
  team: ['user_management'],
};

/** Is this guide section about something the account can use? `hasAny` from makeEntitlement. */
export function sectionVisible(id, { hasAny }) {
  const keys = SECTION_FEATURES[id];
  return !keys || hasAny(keys);
}
