import { useQuery } from '@tanstack/react-query';
import api from '@/core/services/api';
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
  const spacesQ = useQuery({
    queryKey: ['help', 'spaces'],
    queryFn: () => api.get('/spaces').then((r) => r.data?.data || []),
    enabled: canCount, ...opts,
  });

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
      title: 'Draw your first counting area',
      why: 'Mark a room or a door to see how many people are there, and how busy it gets.',
      href: '/occupancy/zone-setup',
      action: 'Draw an area',
      show: canCount,
      done: known(spacesQ, (rows) => rows.length > 0),
      status: spacesQ.isSuccess ? `${spacesQ.data.length} area${spacesQ.data.length === 1 ? '' : 's'}` : null,
    },
  ].filter((s) => s.show);

  const doneCount = steps.filter((s) => s.done === true).length;
  const next = steps.find((s) => s.done === false) || null;
  const loading = steps.some((s) => s.done === null) && [healthQ, emailsQ, usersQ, spacesQ].some((q) => q.isLoading);

  return { steps, doneCount, next, loading };
}
