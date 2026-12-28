import { SectionLink, H2, H3, P, B, Note, StepList, BulletList, Table } from './guidePrimitives';

// The full guide, one entry per section: { title, body }. The help pages show
// a section on its own (?section=id), so each body must read without the
// others. Grouping and order live in helpLook.js (GUIDE_GROUPS).

const SALES_EMAIL = 'sales@drishyam.ai';

// ─── Sections ─────────────────────────────────────────────────────────────────

export const GUIDE = {
  'introduction': {
    title: 'Welcome to Drishyam',
    body: (
      <>
          {/* ── Welcome ── */}
          <H2 id="introduction">Welcome to Drishyam</H2>
          <P>
            Drishyam lets you watch, record and look back at your cameras from anywhere, in one place.
            Open it in your browser, see your cameras live, and find any moment from your recordings in a
            few clicks.
          </P>
          <P>
            Everything is in the menu on the left. You only see the parts that are switched on for your
            account, so your menu may be shorter than the one described here.
          </P>
          <Note type="tip">
            New here? Go to <SectionLink id="quick-start">Getting started</SectionLink> and
            you will see your first camera in a few minutes.
          </Note>
      </>
    ),
  },
  'quick-start': {
    title: 'Getting started',
    body: (
      <>
          {/* ── Getting started ── */}
          <H2 id="quick-start">Getting started</H2>
          <StepList steps={[
            <>Open <B>Setup → Add cameras</B> and add your recorder (NVR/DVR) or a single camera. Keep its address, username and password handy.</>,
            <>Drishyam finds the cameras on your recorder. Give each one a name you will recognise, like "Main gate" or "Store front".</>,
            <>Open <B>Cameras → Watch live</B>. Your cameras appear within a few seconds.</>,
            <>To look back at something, open <B>Cameras → Recordings</B>, pick a camera, a date and a time.</>,
          ]} />
          <Note type="info">
            If a camera does not show a picture, open <B>Setup → Camera status</B>. It tells you in plain words
            whether the camera or the recorder is offline.
          </Note>
      </>
    ),
  },
  'home': {
    title: 'Home',
    body: (
      <>
          {/* ── Home ── */}
          <H2 id="home">Home</H2>
          <P>
            <B>Home</B> is the first page you see after you log in. It shows what is happening on your
            cameras right now: how many cameras are working, the latest alerts, and shortcuts to the pages
            you use most. Click any card to open that page.
          </P>
      </>
    ),
  },
  'live-view': {
    title: 'Watch live',
    body: (
      <>
          {/* ── Watch live ── */}
          <H2 id="live-view">Watch live</H2>
          <P>
            <B>Cameras → Watch live</B> shows your cameras as they are right now.
          </P>
          <BulletList items={[
            'Click a camera to see it large.',
            'Switch between one camera and a grid of cameras from the top of the page.',
            'If the internet drops for a moment, the picture comes back on its own. You do not need to refresh.',
            'On a slow connection, choose a lower picture quality for that camera so it plays smoothly.',
          ]} />
      </>
    ),
  },
  'video-wall': {
    title: 'Video wall',
    body: (
      <>
          {/* ── Video wall ── */}
          <H2 id="video-wall">Video wall</H2>
          <P>
            <B>Cameras → Video wall</B> shows many cameras on one screen, which is useful on a big monitor in a
            security room or at a reception desk. Pick a wall, then open it full screen.
          </P>
      </>
    ),
  },
  'recordings': {
    title: 'Recordings',
    body: (
      <>
          {/* ── Recordings ── */}
          <H2 id="recordings">Recordings</H2>
          <P>
            <B>Cameras → Recordings</B> is where you go back in time. Depending on your account, it has up
            to three tabs:
          </P>
          <Table
            head={['Tab', 'What it shows']}
            rows={[
              ['Site recorder', 'Footage saved on your own recorder (NVR/DVR) at your site. Nothing needs to be uploaded first.'],
              ['Cloud', 'Clips saved by Drishyam in the cloud, so you can watch them even if your recorder is switched off.'],
              ['Timelapse', 'A whole day or week squeezed into a few minutes, handy for seeing how work progressed.'],
            ]}
          />
          <H3>Finding a moment</H3>
          <StepList steps={[
            'Pick the camera and the date.',
            'Click on the timeline to jump to that time.',
            'Use the speed buttons to fast-forward.',
            'To keep a piece of video, select the start and end and download it.',
          ]} />
      </>
    ),
  },
  'map': {
    title: 'Map',
    body: (
      <>
          {/* ── Map ── */}
          <H2 id="map">Map</H2>
          <P>
            <B>Cameras → Map</B> shows where your sites and cameras are. Click a site to see its cameras.
            This is most useful when you have cameras in more than one place.
          </P>
      </>
    ),
  },
  'alerts': {
    title: 'Alerts',
    body: (
      <>
          {/* ── Alerts ── */}
          <H2 id="alerts">Alerts</H2>
          <P>
            If your account includes alerts, <B>Alerts</B> lists the things that need your attention, such as a
            camera going offline. You can also get them by email or on your phone. Ask us to switch these on
            if you do not see them.
          </P>
          <BulletList items={[
            'Click an alert to see the picture or clip from the moment it happened.',
            'Mark an alert as seen once you have dealt with it, so your team knows it is handled.',
            <>To choose who gets alert emails, go to <B>Setup → Settings → Alert Emails</B>.</>,
          ]} />
      </>
    ),
  },
  'activity-history': {
    title: 'Activity history',
    body: (
      <>
          {/* ── Activity history ── */}
          <H2 id="activity-history">Activity history</H2>
          <P>
            <B>Alerts → Activity history</B> is a day-by-day list of everything your cameras noticed, not only
            the alerts. Pick a date, a camera or a type of event to narrow the list, then click a row to see
            the picture.
          </P>
      </>
    ),
  },
  'people': {
    title: 'People',
    body: (
      <>
          {/* ═══ Smart features ═══ */}
          <Note type="info">
            The <B>Smart features</B> and <B>Investigation tools</B> below come with the <B>AI + VMS</B> plan.
            Each one is switched on separately, so you may only see some of them in your menu.
          </Note>

          {/* ── People ── */}
          <H2 id="people">People</H2>
          <P>
            <B>Smart features → People</B> helps you recognise, find and follow people on your cameras.
          </P>
          <Table
            head={['Page', 'What it does']}
            rows={[
              ['Known people', 'Keep a list of people (staff, VIPs, or people who are not allowed in). You get an alert when one of them is seen.'],
              ['Teach faces', 'Drishyam groups the faces your cameras keep seeing. Give a face a name once, and it is recognised from then on.'],
              ['Find a person', 'Upload or pick a photo of someone and search every camera for them.'],
              ['Track a person', 'Follow one person from camera to camera, live or in recordings.'],
              ['Where they went', 'Shows a person’s route around your site on a map, step by step.'],
            ]}
          />
          <H3>Adding someone to Known people</H3>
          <StepList steps={[
            <>Open <B>People → Known people</B> and click <B>Add</B>.</>,
            'Type their name and upload one or more clear photos of their face, looking at the camera.',
            'Choose the group (for example Staff or Not allowed) and save.',
          ]} />
          <Note type="tip">
            Clear, well-lit, front-facing photos work best. Add two or three photos of the same person for
            better results.
          </Note>
      </>
    ),
  },
  'counting': {
    title: 'Counting',
    body: (
      <>
          {/* ── Counting ── */}
          <H2 id="counting">Counting</H2>
          <P>
            <B>Smart features → Counting</B> tells you how many people are inside each detection area, and
            how busy it has been. A <B>detection area</B> is a shape you draw on a camera’s picture — it is part
            of the picture, not a place in your building. (A place with cameras in it is an <B>area</B>, set up
            under Camera setup → Areas, and a camera’s own location is its <B>site</B>.)
          </P>
          <Table
            head={['Page', 'What it does']}
            rows={[
              ['People count', 'How many people are inside each detection area right now.'],
              ['Past Headcount Data', 'How busy each detection area was on earlier days and at which hours, so you can plan staff.'],
              ['Detection areas', 'Where you draw the shapes and door lines, on each camera’s picture, that Drishyam counts inside.'],
            ]}
          />
          <H3>Setting up a detection area</H3>
          <StepList steps={[
            <>Open <B>Counting → Detection areas</B> and pick a camera.</>,
            'Draw the detection area on the camera’s picture by clicking its corners, or draw a line across a door to count people going in and out.',
            'Give it a name, like "Shop floor" or "Main door", and save.',
            <>Counts start appearing in <B>People count</B> within a minute.</>,
          ]} />
          <Note type="info">
            If a detection area is not counting, the list on the Detection areas page tells you why (for
            example, the camera is offline) and where to fix it.
          </Note>
      </>
    ),
  },
  'safety': {
    title: 'Safety',
    body: (
      <>
          {/* ── Safety ── */}
          <H2 id="safety">Safety</H2>
          <P>
            <B>Smart features → Safety</B> warns you about danger as soon as a camera sees it.
          </P>
          <Table
            head={['Page', 'What it warns you about']}
            rows={[
              ['No-entry alerts', 'Someone walked into a detection area you marked no-entry, such as a store room or a roof. You mark it on the camera’s picture under Counting → Detection areas.'],
              ['Weapon alerts', 'A gun or a knife was seen on camera.'],
              ['Fire & smoke', 'Fire or smoke was seen on camera.'],
              ['Fights', 'Fighting or pushing was seen on camera.'],
            ]}
          />
          <Note type="warning">
            These alerts help your team react faster, but they are not a replacement for fire alarms or calling
            the police. Always check the picture before you act.
          </Note>
      </>
    ),
  },
  'number-plates': {
    title: 'Number plates',
    body: (
      <>
          {/* ── Number plates ── */}
          <H2 id="number-plates">Number plates</H2>
          <P>
            <B>Smart features → Number plates</B> reads the number plate of every vehicle at your gates. The page has tabs:
          </P>
          <Table
            head={['Tab', 'What it does']}
            rows={[
              ['Find & Track', 'Type a number plate to see when and where that vehicle was seen.'],
              ['Live', 'Plates being read right now, as vehicles come and go.'],
              ['Outside Vehicles', 'Vehicles registered in another state or region.'],
              ['Vehicle Records', 'The full list of plates read, which you can search and download.'],
              ['Check Reads', 'Check and correct plates the camera was not sure about.'],
            ]}
          />
      </>
    ),
  },
  'staff': {
    title: 'Staff activity',
    body: (
      <>
          {/* ── Staff activity ── */}
          <H2 id="staff">Staff activity</H2>
          <P>
            <B>Smart features → Staff activity</B> shows what is happening at work: who is present, which counters
            or rooms are covered, and how activity changes through the day. The pages you see depend on your type
            of business (shop, office, college or school), for example:
          </P>
          <BulletList items={[
            <><B>Overview</B>: today at a glance.</>,
            <><B>Attendance</B>: who came in, and when.</>,
            <><B>Activity log</B> and <B>Trends</B>: what happened, and how it compares with other days.</>,
            <><B>Staff performance</B> or <B>Productivity</B>: how busy each person or team was.</>,
            <><B>Rules</B>: set what counts as a problem, such as a counter left empty for 10 minutes.</>,
            <><B>Activity reports</B>: download a summary for a day, week or month.</>,
          ]} />
      </>
    ),
  },
  'detections': {
    title: 'Live detections',
    body: (
      <>
          {/* ── Live detections ── */}
          <H2 id="detections">Live detections</H2>
          <P>
            <B>Smart features → Live detections</B> is a running list of everything the cameras detect as it
            happens: people, vehicles, faces and alerts. Use the filters at the top to show one camera or one type.
          </P>
      </>
    ),
  },
  'smart-search': {
    title: 'Smart Search and Click to track',
    body: (
      <>
          {/* ═══ Investigation tools ═══ */}

          {/* ── Smart Search ── */}
          <H2 id="smart-search">Smart Search and Click to track</H2>
          <P>
            <B>Investigation tools → Smart Search</B> finds people by describing them, for example
            "man in a red shirt with a backpack near the main gate yesterday evening". Drishyam looks across every
            camera and shows the best matches.
          </P>
          <P>
            <B>Click to track</B>: pick a person from a result or a recording, and Drishyam shows you where they went
            next across your cameras.
          </P>
      </>
    ),
  },
  'ask': {
    title: 'Ask Drishyam',
    body: (
      <>
          {/* ── Ask Drishyam ── */}
          <H2 id="ask">Ask Drishyam</H2>
          <P>
            <B>Investigation tools → Ask Drishyam</B> lets you ask questions in plain English or Hindi, such as
            "What happened at the store room last night?" or "How many people came in before 10 AM?". The answer
            comes with the clips and pictures it is based on, so you can check it yourself.
          </P>
      </>
    ),
  },
  'imports': {
    title: 'Import video and Audio search',
    body: (
      <>
          {/* ── Import & audio ── */}
          <H2 id="imports">Import video and Audio search</H2>
          <BulletList items={[
            <><B>Import video</B>: bring in video from a phone, a USB drive or another recorder. Once it is imported, you can search it just like a camera.</>,
            <><B>Audio search</B>: search for words that were said in imported videos and in recordings that have been turned into text.</>,
          ]} />
      </>
    ),
  },
  'cases': {
    title: 'Cases and Evidence',
    body: (
      <>
          {/* ── Cases & evidence ── */}
          <H2 id="cases">Cases and Evidence</H2>
          <P>
            When something happens, open a <B>Case</B> to keep everything about it in one place: the people involved,
            clips, pictures and your notes. You can add teammates to a case, and put it on <B>legal hold</B> so
            nothing in it is deleted.
          </P>
          <P>
            <B>Evidence</B> creates a sealed evidence pack from a case that you can hand to the police or a lawyer.
            Anyone who gets the pack can check that it has not been changed since it was made. Every export is
            recorded in the export log.
          </P>
      </>
    ),
  },
  'reports': {
    title: 'Reports',
    body: (
      <>
          {/* ── Reports ── */}
          <H2 id="reports">Reports</H2>
          <P>
            <B>Reports</B> makes summaries you can download as PDF or CSV (for example alerts, people counts or
            attendance for a date range). To get a report emailed to you on a schedule, go to
            <B> Setup → Settings → Reports</B>.
          </P>
      </>
    ),
  },
  'cameras': {
    title: 'Add cameras',
    body: (
      <>
          {/* ── Add cameras ── */}
          <H2 id="cameras">Add cameras</H2>
          <StepList steps={[
            <>Open <B>Setup → Add cameras</B>.</>,
            'Choose whether you are adding a recorder (NVR/DVR) with many cameras, or a single camera.',
            "Enter the recorder's address, username and password. These are the same details you use to log in to the recorder itself.",
            <>Click <B>Save</B>. Your cameras appear in the list and in <B>Watch live</B>.</>,
          ]} />
          <Note type="warning">
            Your recorder must be reachable from the internet. If you are not sure, ask the person who installed
            your cameras, or contact us and we will help you set it up.
          </Note>
          <P>
            You can add up to the number of cameras in your plan. The page shows how many you have left.
          </P>
      </>
    ),
  },
  'camera-status': {
    title: 'Camera status',
    body: (
      <>
          {/* ── Camera status ── */}
          <H2 id="camera-status">Camera status</H2>
          <P>
            <B>Setup → Camera status</B> shows every camera and whether it is working.
          </P>
          <Table
            head={['Status', 'What it means']}
            rows={[
              ['Online', 'The camera is working.'],
              ['Offline', 'Drishyam cannot reach the camera. Check its power and cable.'],
              ['Recorder offline', 'The whole recorder cannot be reached. Check the power and internet at that site.'],
            ]}
          />
      </>
    ),
  },
  'team': {
    title: 'Your team',
    body: (
      <>
          {/* ── Your team ── */}
          <H2 id="team">Your team</H2>
          <P>
            Add the people who need to watch your cameras in <B>Setup → Users</B>. Each person gets their own
            login, and you choose what they are allowed to see and do. When someone leaves, remove them and
            their access stops straight away.
          </P>
      </>
    ),
  },
  'settings': {
    title: 'Settings',
    body: (
      <>
          {/* ── Settings ── */}
          <H2 id="settings">Settings</H2>
          <P>
            <B>Setup → Settings</B> is where you control your account. The tabs on the left:
          </P>
          <Table
            head={['Tab', 'What you can do there']}
            rows={[
              ['Overview', 'See your account at a glance and the setup steps we recommend.'],
              ['Organization', 'Your company name, plan, contacts and renewal date.'],
              ['Feature Controls', 'Switch smart features on or off for your cameras.'],
              ['Reports', 'Get summaries emailed to you every day or week.'],
              ['Alert Emails', 'Choose which email addresses receive alerts.'],
              ['Security & Privacy', 'Set login rules and how long pictures and logs are kept.'],
              ['Manage Users', 'Add people, choose their role and the cameras they can see (admins only).'],
            ]}
          />
      </>
    ),
  },
  'account': {
    title: 'Your account',
    body: (
      <>
          {/* ── Your account ── */}
          <H2 id="account">Your account</H2>
          <H3>Changing your name or email</H3>
          <P>
            Go to <B>Setup → Settings</B>. Changes are saved straight away. If you change your email, use the
            new email the next time you log in.
          </P>
          <H3>Changing your password</H3>
          <P>
            Go to <B>Setup → Settings → Change password</B>. Use at least 8 characters, with a capital letter,
            a small letter and a number. You will be signed out on your other devices.
          </P>
          <H3>Forgot your password?</H3>
          <P>
            On the login page, click <B>Forgot password?</B> and enter your email. We send you a link that works
            once, for one hour. Check your spam folder if it does not arrive.
          </P>
      </>
    ),
  },
  'plans': {
    title: 'Basic VMS and AI + VMS',
    body: (
      <>
          {/* ── Plans ── */}
          <H2 id="plans">Basic VMS and AI + VMS</H2>
          <Table
            head={['Plan', 'What you get']}
            rows={[
              ['Basic VMS', 'Watch live, video wall, recordings, camera status and your team.'],
              ['AI + VMS', 'Everything in Basic VMS, plus smart features such as people counting, known-people alerts and no-entry alerts.'],
            ]}
          />
          <Note type="info">
            The number of cameras and the smart features on your account are set by your plan. To add cameras
            or features, write to <B>{SALES_EMAIL}</B>.
          </Note>
      </>
    ),
  },
};
