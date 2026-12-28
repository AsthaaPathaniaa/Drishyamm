import { useQuery } from '@tanstack/react-query';
import api from '@/core/services/api';
import { aiService } from '@/core/services/ai';
import { cameraHealthService } from '@/core/services/cameraHealth';
import { manageUsersService } from '@/core/services/manageUsers';
import { useAuthStore } from '@/core/store/authStore';
import { makeEntitlement } from '@/core/nav/entitlements';

// The "Getting started" checklist, worked out from the account's real data.
// Shared by the Help page and Settings › Overview so the two never disagree.
//
// A step is shown only when the account has the feature behind it (and, for
// Users, the role). `done` is null while its data is still loading, and also
// when the request fails: then we say nothing rather than claim it is done.

// Same roles as the sidebar's Setup › Users row.
const USER_ADMIN_ROLES = ['admin', 'owner', 'user'];

const opts = { staleTime: 60_000, retry: false };

export function useSetupChecklist() {
  const user = useAuthStore((s) => s.user);
  const { has, aiOn } = makeEntitlement(user);
  const canUsers = has('user_management') && USER_ADMIN_ROLES.includes(user?.role);
  const canCount = aiOn && has('headcount');
  const canEmails = has('email_alerts');

  const healthQ = useQuery({ queryKey: ['help', 'camera-health'], queryFn: cameraHealthService.list, ...opts });
  const emailsQ = useQuery({
    queryKey: ['help', 'alert-emails'],
    queryFn: () => api.get('/notifications/emails').then((r) => r.data?.emails || []),
    enabled: canEmails, ...opts,
  });
  const usersQ = useQuery({ queryKey: ['help', 'users'], queryFn: manageUsersService.list, enabled: canUsers, ...opts });
  // DETECTION AREAS, not areas.
  //
  // This step used to count `/spaces` -- the occupancy AREAS set up under
  // Camera setup -- while its button opened Detection areas, where you draw a
  // shape on a camera's picture. Two different things that happen to share a
  // word, so the step could not be cleared by the control it offered: an
  // operator could draw every shape in the building and the checklist would
  // still read "not done", and the only way to tick it was a screen the step
  // never mentioned. Counted from the cameras' own saved shapes, which is
  // exactly what the button writes.
  const zonesQ = useQuery({
    queryKey: ['help', 'detection-areas'],
    queryFn: () => aiService.listCameraAiSettings().then((p) => p?.data || []),
    enabled: canCount, ...opts,
  });

  // One camera's drawn-and-live shapes. `enabled !== false` is the same
  // reading cameraFeatures uses for the AI drawer's "Edit detection areas" state, so the
  // checklist and the drawer cannot disagree about whether anything is drawn.
  const drawnOn = (row) => (Array.isArray(row?.headcount?.zones)
    ? row.headcount.zones.filter((z) => z && z.enabled !== false).length
    : 0);

  const known = (q, fn) => (q.isSuccess ? fn(q.data) : null);
  const total = healthQ.data?.summary?.total ?? 0;
  const online = healthQ.data?.summary?.online ?? 0;

  const steps = [
    {
      id: 'cameras',
      title: 'Add your cameras',
      why: 'Connect your recorder or cameras so you can watch them live and look back at recordings.',
      href: '/camera-setup',
      action: 'Add cameras',
      show: has('camera_setup'),
      done: known(healthQ, () => total > 0),
      status: healthQ.isSuccess ? (total ? `${total} camera${total === 1 ? '' : 's'} added` : 'No cameras yet') : null,
    },
    {
      id: 'online',
      title: 'Check every camera is working',
      why: 'An offline camera records nothing. Fix it now, not after something has happened.',
      href: '/health',
      action: 'Open Camera status',
      show: has('camera_health'),
      done: known(healthQ, () => total > 0 && online === total),
      status: healthQ.isSuccess && total ? `${online} of ${total} online` : null,
    },
    {
      id: 'emails',
      title: 'Choose who gets alert emails',
      why: 'So the right person hears about a problem even when nobody is watching the screen.',
      href: '/settings?tab=notifications',
      action: 'Set alert emails',
      show: canEmails,
      done: known(emailsQ, (rows) => rows.length > 0),
      status: emailsQ.isSuccess ? `${emailsQ.data.length} address${emailsQ.data.length === 1 ? '' : 'es'}` : null,
    },
    {
      id: 'team',
      title: 'Invite your team',
      why: 'Give each person their own login, so you control what they see, and can remove them at once.',
      href: '/settings?tab=users',
      action: 'Add users',
      show: canUsers,
      done: known(usersQ, (rows) => (rows?.length ?? 0) > 1),
      status: usersQ.isSuccess ? `${usersQ.data?.length ?? 0} user${usersQ.data?.length === 1 ? '' : 's'}` : null,
    },
    {
      id: 'counting',
      title: 'Draw your first detection area',
      why: 'Mark the part of a camera’s picture to count people in, or a line across a door, to see how many '
         + 'people are there and how busy it gets.',
      href: '/occupancy/zone-setup',
      action: 'Draw a detection area',
      show: canCount,
      done: known(zonesQ, (rows) => rows.some((r) => drawnOn(r) > 0)),
      status: zonesQ.isSuccess
        ? (() => {
          const n = zonesQ.data.reduce((sum, r) => sum + drawnOn(r), 0);
          return `${n} detection area${n === 1 ? '' : 's'}`;
        })()
        : null,
    },
  ].filter((s) => s.show);

  const doneCount = steps.filter((s) => s.done === true).length;
  const next = steps.find((s) => s.done === false) || null;
  const loading = steps.some((s) => s.done === null) && [healthQ, emailsQ, usersQ, zonesQ].some((q) => q.isLoading);

  return { steps, doneCount, next, loading };
}
