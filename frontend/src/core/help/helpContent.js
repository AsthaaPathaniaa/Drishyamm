// Help centre content: topics and short answers.
//
// One list feeds the search box, the topic cards (with their answer counts)
// and Popular questions, so an answer is written once. `guide` is the anchor
// of the long-form section in the full guide below (core/pages/Help.jsx) that
// "Read the whole answer" jumps to.
//
// `feature` / `featureAny` use the same keys as the sidebar (core/nav/
// entitlements.js): an answer about a feature the account does not have is
// not shown, so the counts match what the person can actually use.
//
// Write like the menu: plain words, no acronyms, the menu's own names.

export const TOPICS = [
  { id: 'start',     label: 'Getting started',   summary: 'Your first camera, and finding your way around.' },
  { id: 'watch',     label: 'Watching & recordings', summary: 'Live view, the video wall, and going back in time.' },
  { id: 'alerts',    label: 'Alerts',            summary: 'What needs your attention, and who gets told.' },
  { id: 'smart',     label: 'Smart features',    summary: 'Faces, counting, safety alerts, number plates, staff.' },
  { id: 'investigate', label: 'Investigation',   summary: 'Search, track, cases and sealed evidence.' },
  { id: 'setup',     label: 'Cameras & setup',   summary: 'Adding cameras, camera status, your team, settings.' },
  { id: 'account',   label: 'Account & plans',   summary: 'Passwords, logging in, and what your plan includes.' },
];

export const ANSWERS = [
  // ── Getting started ──
  { id: 'first-camera', topic: 'start', guide: 'quick-start',
    q: 'How do I add my first camera?',
    a: 'Open Setup → Add cameras, add your recorder (NVR/DVR) or a single camera with its address, username and password, then open Watch live.',
    keywords: 'start begin setup nvr dvr recorder new' },
  { id: 'menu-missing', topic: 'start', guide: 'introduction',
    q: 'Why is a page missing from my menu?',
    a: 'You only see the features switched on for your account. Write to us to switch on more.',
    keywords: 'hidden not showing feature menu' },
  { id: 'home-page', topic: 'start', guide: 'home',
    q: 'What does the Home page show?',
    a: 'What is happening right now: how many cameras are working, the latest alerts, and shortcuts to the pages you use most.',
    keywords: 'dashboard home overview' },

  // ── Watching & recordings ──
  { id: 'watch-live', topic: 'watch', guide: 'live-view',
    q: 'How do I watch my cameras live?',
    a: 'Open Cameras → Watch live. Click a camera to see it large, or switch to a grid from the top of the page.',
    keywords: 'live view stream grid' },
  { id: 'slow-video', topic: 'watch', guide: 'live-view',
    q: 'The video is slow or keeps pausing.',
    a: 'Usually a slow internet connection. Choose a lower picture quality for that camera, or watch fewer cameras at once.',
    keywords: 'buffering lag freeze slow stuck quality' },
  { id: 'video-wall', topic: 'watch', guide: 'video-wall', feature: 'monitor_wall',
    q: 'How do I show many cameras on one big screen?',
    a: 'Open Cameras → Video wall, pick a wall, then open it full screen.',
    keywords: 'monitor wall tv screen control room' },
  { id: 'find-recording', topic: 'watch', guide: 'recordings', featureAny: ['playback', 'cloud_recordings'],
    q: 'How do I find an old recording?',
    a: 'Open Cameras → Recordings, pick the camera and date, then click the timeline to jump to that time.',
    keywords: 'playback past footage history yesterday timeline' },
  { id: 'download-clip', topic: 'watch', guide: 'recordings', featureAny: ['playback', 'cloud_recordings'],
    q: 'How do I download a piece of video?',
    a: 'In Recordings, select the start and end of the part you want and click download.',
    keywords: 'save export clip download' },
  { id: 'how-long-kept', topic: 'watch', guide: 'recordings',
    q: 'How long are my recordings kept?',
    a: 'On your recorder, as long as its disk has space. Cloud clips, for the number of days set on your account.',
    keywords: 'retention storage days keep delete' },
  { id: 'map', topic: 'watch', guide: 'map', feature: 'map',
    q: 'Where can I see my sites on a map?',
    a: 'Open Cameras → Map and click a site to see its cameras.',
    keywords: 'location site map' },

  // ── Alerts ──
  { id: 'alerts-what', topic: 'alerts', guide: 'alerts', feature: 'alerts',
    q: 'Where do I see alerts?',
    a: 'Open Alerts. Click one to see the picture or clip from that moment, and mark it as seen when it is handled.',
    keywords: 'notification warning alarm' },
  { id: 'alert-emails', topic: 'alerts', guide: 'settings', feature: 'email_alerts',
    q: 'How do I get alerts by email?',
    a: 'Go to Setup → Settings → Alert Emails, add the address and choose which alerts it receives.',
    keywords: 'email mail notify recipient' },
  { id: 'activity-history', topic: 'alerts', guide: 'activity-history', feature: 'event_log',
    q: 'Where is everything the cameras noticed?',
    a: 'Alerts → Activity history lists it day by day. Filter by date, camera or type.',
    keywords: 'event log history detections list' },

  // ── Smart features ──
  { id: 'known-people', topic: 'smart', guide: 'people', feature: 'face_watchlist',
    q: 'How do I get an alert when a certain person is seen?',
    a: 'Add them in People → Known people with two or three clear, front-facing photos.',
    keywords: 'face watchlist vip blacklist recognise recognition' },
  { id: 'teach-faces', topic: 'smart', guide: 'people', feature: 'face_detection',
    q: 'How do I name the faces my cameras see?',
    a: 'Open People → Teach faces. Give a face a name once and it is recognised from then on.',
    keywords: 'face learning label name' },
  { id: 'find-person', topic: 'smart', guide: 'people', feature: 'person_search',
    q: 'How do I find one person on every camera?',
    a: 'Open People → Find a person and pick or upload a photo of them.',
    keywords: 'search person photo' },
  { id: 'track-person', topic: 'smart', guide: 'people', featureAny: ['person_tracker', 'journey_map'],
    q: 'How do I follow someone across cameras?',
    a: 'Use People → Track a person, live or in recordings. Where they went shows their route on a map.',
    keywords: 'track follow journey route path' },
  { id: 'people-count', topic: 'smart', guide: 'counting', feature: 'headcount',
    q: 'How do I count people in part of a camera’s picture?',
    a: 'Draw a detection area, or a door line, on the camera’s picture in Counting → Detection areas. Counts appear in People count within a minute.',
    keywords: 'headcount occupancy count zone door area detection' },
  { id: 'not-counting', topic: 'smart', guide: 'counting', feature: 'headcount',
    q: 'Why is a detection area not counting?',
    a: 'The list on Detection areas says why (for example the camera is offline) and where to fix it.',
    keywords: 'zero broken not working count' },
  { id: 'past-counts', topic: 'smart', guide: 'counting', feature: 'headcount',
    q: 'How busy was it last week?',
    a: 'Open Counting → Past Headcount Data to see each detection area by day and hour.',
    keywords: 'trend history busy usage' },
  { id: 'no-entry', topic: 'smart', guide: 'safety', feature: 'restricted_zone',
    q: 'How do I get told when someone enters a place nobody should?',
    a: 'Draw a detection area on that camera’s picture in Counting → Detection areas and mark it no-entry. Anyone seen inside it shows up in Safety → No-entry alerts.',
    keywords: 'restricted zone intrusion breach no-entry area' },
  { id: 'danger-alerts', topic: 'smart', guide: 'safety', featureAny: ['weapon', 'fire', 'aggression'],
    q: 'Can Drishyam warn me about fire, weapons or fights?',
    a: 'Yes, under Safety. Always check the picture before acting: these alerts do not replace fire alarms or the police.',
    keywords: 'fire smoke weapon gun knife fight aggression' },
  { id: 'number-plates', topic: 'smart', guide: 'number-plates', feature: 'anpr',
    q: 'How do I look up a vehicle?',
    a: 'Open Number plates → Find & Track and type the plate to see when and where it was seen.',
    keywords: 'anpr vehicle car plate gate' },
  { id: 'staff-activity', topic: 'smart', guide: 'staff', feature: 'activity',
    q: 'Can I see staff attendance and activity?',
    a: 'Yes, under Staff activity. The pages depend on your type of business: shop, office, college or school.',
    keywords: 'attendance staff employee productivity' },
  { id: 'live-detections', topic: 'smart', guide: 'detections', feature: 'ai_feed',
    q: 'Where can I see everything detected right now?',
    a: 'Smart features → Live detections lists people, vehicles and alerts as they happen.',
    keywords: 'ai feed live detections stream' },

  // ── Investigation ──
  { id: 'smart-search', topic: 'investigate', guide: 'smart-search', feature: 'investigate_search',
    q: 'Can I search by describing someone?',
    a: 'Yes. In Smart Search type something like "man in a red shirt with a backpack near the gate yesterday evening".',
    keywords: 'describe clothes search find' },
  { id: 'ask', topic: 'investigate', guide: 'ask', feature: 'investigate_ask',
    q: 'Can I ask questions in plain words?',
    a: 'Yes. Ask Drishyam answers in English or Hindi, with the clips the answer is based on.',
    keywords: 'question chat hindi summary' },
  { id: 'import-video', topic: 'investigate', guide: 'imports', feature: 'investigate_import',
    q: 'Can I search a video from a phone or USB drive?',
    a: 'Yes. Bring it in with Import video, then search it like a camera.',
    keywords: 'upload import usb phone file' },
  { id: 'cases', topic: 'investigate', guide: 'cases', feature: 'investigate_cases',
    q: 'How do I keep everything about one incident together?',
    a: 'Open a Case and add people, clips, pictures and notes. Legal hold stops anything in it being deleted.',
    keywords: 'case incident legal hold' },
  { id: 'evidence', topic: 'investigate', guide: 'cases', feature: 'evidence_export',
    q: 'How do I give footage to the police?',
    a: 'Create a sealed evidence pack under Evidence. Anyone can check it has not been changed.',
    keywords: 'evidence police lawyer export seal' },
  { id: 'reports', topic: 'investigate', guide: 'reports', feature: 'reports',
    q: 'How do I get a report?',
    a: 'Open Reports for a date range, or get one emailed on a schedule from Setup → Settings → Reports.',
    keywords: 'report pdf csv download schedule' },

  // ── Cameras & setup ──
  { id: 'camera-offline', topic: 'setup', guide: 'camera-status',
    q: 'My camera is not showing a picture. What do I do?',
    a: 'Open Setup → Camera status. Offline means check the camera’s power and cable; recorder offline means check power and internet at that site.',
    keywords: 'offline black no picture not working broken down' },
  { id: 'add-recorder', topic: 'setup', guide: 'cameras', feature: 'camera_setup',
    q: 'How do I add a recorder (NVR/DVR)?',
    a: 'Open Setup → Add cameras, choose recorder and enter the same address, username and password you use on the recorder itself.',
    keywords: 'nvr dvr recorder add camera ip' },
  { id: 'add-user', topic: 'setup', guide: 'team', feature: 'user_management',
    q: 'How do I give someone in my team access?',
    a: 'Add them in Setup → Users and choose what they can see. Remove them and their access stops straight away.',
    keywords: 'user team staff login access role' },
  { id: 'settings-tabs', topic: 'setup', guide: 'settings',
    q: 'What can I change in Settings?',
    a: 'Your organisation, which smart features are on, scheduled reports, alert emails, security rules and users.',
    keywords: 'settings preferences configure' },
  { id: 'who-sees', topic: 'setup', guide: 'team',
    q: 'Who can see my cameras?',
    a: 'Only you and the people you add in Setup → Users, over an encrypted connection.',
    keywords: 'privacy security access' },

  // ── Account & plans ──
  { id: 'change-password', topic: 'account', guide: 'account',
    q: 'How do I change my password?',
    a: 'Setup → Settings → Change password. Use 8 or more characters with a capital, a small letter and a number.',
    keywords: 'password reset change' },
  { id: 'forgot-password', topic: 'account', guide: 'account',
    q: 'I forgot my password.',
    a: 'Click Forgot password? on the login page. The link works once, for one hour. Check your spam folder.',
    keywords: 'forgot reset login locked' },
  { id: 'logged-out', topic: 'account', guide: 'account',
    q: 'Why am I being logged out?',
    a: 'You stay logged in for up to 30 days, unless you change your password, log out, or use a private window.',
    keywords: 'logout session signed out' },
  { id: 'phone', topic: 'account', guide: 'account',
    q: 'Can I use Drishyam on my phone?',
    a: 'Yes, in Chrome or Safari. Add it to your home screen so it opens like an app.',
    keywords: 'mobile phone app android iphone' },
  { id: 'browsers', topic: 'account', guide: 'account',
    q: 'Which browsers work?',
    a: 'Recent versions of Chrome, Edge, Firefox and Safari, on computers and phones.',
    keywords: 'browser chrome edge firefox safari support' },
  { id: 'plans', topic: 'account', guide: 'plans',
    q: 'What is the difference between Basic VMS and AI + VMS?',
    a: 'Basic VMS is cameras, recordings and your team. AI + VMS adds the smart features and investigation tools.',
    keywords: 'plan price upgrade ai tier' },
];

/** Hand-picked until we log which answers people open. */
export const POPULAR_IDS = ['camera-offline', 'find-recording', 'first-camera', 'slow-video', 'alert-emails', 'add-user'];

/** The chips under the search box: each runs that search. */
export const STARTER_QUERIES = ['Camera offline', 'Add a recorder', 'Find a recording', 'Count people', 'Alert emails'];

/** Answers this account may see. `has` / `hasAny` come from makeEntitlement. */
export function visibleAnswers({ has, hasAny }) {
  return ANSWERS.filter((x) => (x.featureAny ? hasAny(x.featureAny) : !x.feature || has(x.feature)));
}

const norm = (s) => s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}\s]/gu, ' ');

/**
 * Rank answers for a query. Every word must appear somewhere (question,
 * keywords or answer); a question hit weighs most. A word also matches a
 * longer one that starts with it, so a half-typed word already finds results.
 */
export function searchAnswers(answers, query, limit = 8) {
  const words = norm(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const scored = [];
  for (const ans of answers) {
    const fields = [[norm(ans.q), 3], [norm(ans.keywords || ''), 2], [norm(ans.a), 1]];
    let score = 0;
    let all = true;
    for (const w of words) {
      let best = 0;
      for (const [text, weight] of fields) {
        if (text.split(/\s+/).some((t) => t.startsWith(w))) best = Math.max(best, weight);
      }
      if (!best) { all = false; break; }
      score += best;
    }
    if (all) scored.push({ ans, score });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, limit).map((s) => s.ans);
}
