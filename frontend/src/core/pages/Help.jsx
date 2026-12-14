import { useMemo } from 'react';
import { useAuthStore } from '@/core/store/authStore';
import { makeEntitlement } from '@/core/nav/entitlements';
import { TOPICS, visibleAnswers } from '@/core/help/helpContent';
import { GUIDE_ORDER, sectionVisible } from '@/core/help/helpLook';
import { GUIDE } from '@/core/help/guideSections';
import { useHelpNav } from '@/core/help/useHelpNav';
import { HelpHome, TopicView, SectionView, ContactView } from '@/core/help/HelpCentre';

// Setup › Help. Three views, chosen by the URL so Back works and a view can be
// linked to:
//   /help                    the help home
//   /help?topic=<topic id>   one topic        (topics: core/help/helpContent.js)
//   /help?section=<id>       one guide page   (pages: core/help/guideSections.jsx)
//   /help?section=support    the contact page
//
// Everything is filtered to the account: an answer, topic or guide page about
// a feature the account does not have is not shown, same as the sidebar.

const SUPPORT_EMAIL = 'hello@drishyam.ai';

export default function Help() {
  const user = useAuthStore((s) => s.user);
  const { topic: topicId, section: sectionId } = useHelpNav();

  const { answers, topics, sectionIds } = useMemo(() => {
    const ent = makeEntitlement(user);
    const sectionIds = GUIDE_ORDER.filter((id) => GUIDE[id] && sectionVisible(id, ent));
    const shown = new Set(sectionIds);
    const answers = visibleAnswers(ent).filter((a) => shown.has(a.guide));
    const topics = TOPICS
      .map((t) => ({ ...t, answers: answers.filter((a) => a.topic === t.id) }))
      .filter((t) => t.answers.length);
    return { answers, topics, sectionIds };
  }, [user]);

  const topic = topics.find((t) => t.id === topicId);
  const section = sectionIds.includes(sectionId) ? sectionId : null;

  const contact = sectionId === 'support';

  let view;
  if (contact) view = <ContactView answers={answers} />;
  else if (section) view = <SectionView id={section} answers={answers} sectionIds={sectionIds} />;
  else if (topic) view = <TopicView topic={topic} sectionIds={sectionIds} />;
  else view = <HelpHome answers={answers} topics={topics} />;

  return (
    <div id="help-top" className="mx-auto min-h-[calc(var(--app-vh)-4rem)] max-w-7xl space-y-12 px-4 pt-6 pb-16 scroll-mt-4 sm:px-6 lg:px-8">
      {view}
      {!contact && (
      <p className="text-center text-small text-fg-muted">
        Drishyam Help ·{' '}
        <a href={`mailto:${SUPPORT_EMAIL}`} className="font-medium text-brand-ink hover:underline">{SUPPORT_EMAIL}</a>
      </p>
      )}
    </div>
  );
}
