/**
 * AI Smart Parking — /parking
 *
 * DEMO (front end only, sample data + a live simulation in useParkingStore).
 * Tabs live in the URL (?tab=) so each view is linkable:
 *   control  Control room — levels, bay lights, what needs action, agent feed
 *   tickets  Ticket queue + ticket detail with evidence (picture / GIF / clip)
 *   agent    How the AI agent decides, its rules and cameras
 *   team     Operators, routing, escalation and ticket types (SLA)
 */
import { useCallback, useEffect } from 'react';
import './parking.css';
import { useSearchParams } from 'react-router-dom';
import { Bot, CarFront, LayoutDashboard, Lightbulb, Share2, SquareParking, Ticket, UsersRound, Zap } from 'lucide-react';
import { OperationsPage, PageHeader, PageContent } from '@/core/layout/OperationsPage';
import { useParkingStore } from './useParkingStore';
import ControlRoom from './tabs/ControlRoom';
import TicketsTab from './tabs/TicketsTab';
import AgentTab from './tabs/AgentTab';
import TeamTab from './tabs/TeamTab';
import InsightsTab from './tabs/InsightsTab';
import VehiclesTab from './tabs/VehiclesTab';
import Copilot, { AskButton } from './Copilot';
import TicketSheet from './TicketSheet';
import ShareSheet from './ShareSheet';
import { SITE } from './parking-data';
import { Btn, LiveBadge, SegTabs } from './parking-ui';

const TABS = [
  { id: 'control', label: 'Control room', Icon: LayoutDashboard },
  { id: 'tickets', label: 'Tickets', Icon: Ticket },
  { id: 'insights', label: 'AI insights', Icon: Lightbulb },
  { id: 'vehicles', label: 'Vehicles', Icon: CarFront },
  { id: 'agent', label: 'AI agent', Icon: Bot },
  { id: 'team', label: 'Team & rules', Icon: UsersRound },
];
const TAB_IDS = TABS.map((t) => t.id);

const DESCRIPTION =
  'The AI agent watches every parking camera, tracks each vehicle and applies the rules drawn for each zone: no-parking, fire lane, driving aisle, reserved bays, drop-off time. When a rule is broken for longer than its limit it saves a picture, a short GIF and a video clip, opens a ticket with the reason, assigns it to the operator on shift for that level and notifies them. A ticket nobody acknowledges in time escalates to the supervisor.';

export default function ParkingHub() {
  const [params, setParams] = useSearchParams();
  const start = useParkingStore((s) => s.start);
  const simulate = useParkingStore((s) => s.simulateDetection);
  const detecting = useParkingStore((s) => s.detecting);
  const setOpenId = useParkingStore((s) => s.setOpenId);
  const setCopilot = useParkingStore((s) => s.setCopilotOpen);
  const openShare = useParkingStore((s) => s.openShare);
  const openCount = useParkingStore((s) => s.tickets.filter((t) => t.status === 'open').length);

  // "/" opens the copilot from anywhere on the page (not while typing).
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = (e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || e.target?.isContentEditable) return;
      e.preventDefault();
      setCopilot(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setCopilot]);

  useEffect(() => { start(); }, [start]);

  // ?t=<ticketId> opens that ticket (the link in the notification email).
  useEffect(() => {
    const t = params.get('t');
    if (t) setOpenId(t);
  }, [params, setOpenId]);

  const raw = params.get('tab');
  const tab = TAB_IDS.includes(raw) ? raw : 'control';
  const setTab = useCallback((next) => {
    setParams((prev) => {
      const p = new URLSearchParams(prev);
      p.set('tab', next);
      p.delete('t');
      return p;
    }, { replace: true });
  }, [setParams]);

  // ?tab=vehicles&plate=GJ01AV3320 — a plate's journey (from the copilot,
  // the insights table, or a link in a notification).
  const plate = params.get('plate');
  const showVehicle = useCallback((pl, quiet) => {
    setParams((prev) => {
      const p = new URLSearchParams(prev);
      p.set('tab', 'vehicles');
      p.set('plate', pl);
      p.delete('t');
      return p;
    }, { replace: !!quiet });
  }, [setParams]);

  return (
    <OperationsPage>
      <PageHeader
        icon={SquareParking}
        title="Smart parking"
        tagline={`${SITE.name} · ${SITE.levels} · ${SITE.carBays.toLocaleString('en-IN')} car bays · ${SITE.twoWheelerZones} two-wheeler zones · ${SITE.cameras} cameras`}
        description={DESCRIPTION}
        descriptionAs="tooltip"
        actions={(
          <>
            <LiveBadge />
            <span className="inline-flex h-9 items-center rounded-lg border border-dashed border-line-strong px-2.5 text-[10.5px] font-semibold uppercase tracking-wider text-fg-muted" title="Sample site and a live simulation — not connected to cameras yet">
              Demo data
            </span>
            <span className="mx-0.5 hidden h-6 w-px bg-line sm:block" />
            <Btn onClick={() => openShare('report')} Icon={Share2} title="Send today's report, a ticket or a vehicle to the client">
              <span className="hidden sm:inline">Share</span>
            </Btn>
            <Btn onClick={simulate} disabled={detecting} Icon={Zap} busy={detecting}>
              <span className="hidden sm:inline">{detecting ? 'Detecting…' : 'Simulate detection'}</span>
            </Btn>
            <AskButton />
          </>
        )}
        context={(
          <SegTabs
            active={tab}
            onChange={setTab}
            tabs={TABS.map((t) => (t.id === 'tickets' ? { ...t, count: openCount || null, hot: openCount > 0 } : t))}
          />
        )}
      />

      <PageContent className="pk pk-scroll gap-4" scroll>
        {tab === 'control' ? <ControlRoom onVehicle={showVehicle} />
          : tab === 'tickets' ? <TicketsTab />
            : tab === 'insights' ? <InsightsTab onVehicle={showVehicle} />
              : tab === 'vehicles' ? <VehiclesTab plate={plate} onPlate={showVehicle} />
                : tab === 'agent' ? <AgentTab />
                  : <TeamTab />}
      </PageContent>

      <TicketSheet onVehicle={showVehicle} />
      <Copilot onVehicle={showVehicle} />
      <ShareSheet />
    </OperationsPage>
  );
}
