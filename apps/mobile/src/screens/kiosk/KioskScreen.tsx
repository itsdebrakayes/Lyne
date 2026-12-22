/**
 * KioskScreen — the self-service kiosk at a place's entrance, used by the
 * people who come in. No staff member stands over it.
 *
 * The same screen runs on an iPad signed in once as the location's kiosk
 * account and locked to this app with Guided Access, and as this app's web
 * build inside Lyne Station on a kiosk computer (App.web.tsx).
 *
 *   standby   Tap To Begin, until somebody touches it
 *   home      Touch What You Need: every line with its wait, or, when there are
 *             more lines than fit, What Do You Need Today? and then the lines
 *   questions one to a screen; which ones is lib/kioskFlow.ts
 *   ticket    where to go or the number to keep, then back to standby
 *
 * Everything on it is live:
 *   lines     GET  /services?branch_id=…              name, wait, people waiting
 *   questions GET  /services/:id                      a department's own questions
 *   a line    POST /tickets/walk-in
 *   booking   POST /sessions/check-in-by-code
 *   a matter  POST /sessions/check-in-by-reference    a court's list for today
 *
 * Nothing persists. Start Over is always one touch away, and a kiosk left
 * part-way asks Still There? and then clears, so nobody inherits the last
 * person's name or case number.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import api, { isOffline } from '../../lib/apiClient';
import { haptics } from '../../lib/haptics';
import {
  AREA_CODE, LONGEST, ON_ONE, bookedTicket, canText, courtTicket, dobText, dobToIso, isLastQuestion, kindsOf, lineNote, lineTicket, linesFrom,
  nameCase, phoneText, readiness, sentenceCase, stepAfter, stepBefore,
  type Journey, type KioskAppointment, type KioskCourt, type KioskTicket, type Line, type Place, type Step, type TicketWords, type TypedStep,
} from '../../lib/kioskFlow';
import { ServiceSummary, walkInServices } from '../../lib/mobileData';
import { useIsOffline } from '../../lib/network';
import { placeWords } from '../../lib/placeWords';
import { useInterval } from '../../lib/timing';
import { useAuth } from '../../hooks/useAuth';
import { triagePayload, type TriageAnswers, type TriageQuestion } from '../../components/TriageQuestions';
import { Answers, BackAndOver, Kept, Panel, Typing } from './Asking';
import { BackSoon, Standby, StillThere } from './Blocks';
import { Expected, Instead, Kinds, Tiles, TilesLoading } from './Choosing';
import { Arrive, K, Logo, Page, Stage, T, useUnit, type KeyboardKind } from './kit';
import { Ticket } from './Ticket';

/** After this long untouched the kiosk asks, and after IDLE_CLEAR it starts over. */
const IDLE_ASK = 60;
const IDLE_CLEAR = 80;

/** The lines are read again this often, and a kiosk that has missed two reads says it is not connected. */
const REFRESH_MS = 20_000;
const LOST_AFTER_MS = 35_000;

interface Visit extends Record<TypedStep, string>, Journey {
  step: Step;
  /** Just woken by a touch: the first screen slides in. */
  came: boolean;
  /** The kind of errand chosen on What Do You Need Today?. */
  kind: string | null;
  line: Line | null;
  questions: TriageQuestion[];
  answers: TriageAnswers;
}

const FRESH: Visit = {
  step: 'home', came: false, path: '', fromKind: false, kind: null, line: null, tell: '', questions: [], answers: {},
  num: '', sur: '', name: '', dob: '', reason: '', phone: AREA_CODE,
};
const RESTING: Visit = { ...FRESH, step: 'standby' };

const TYPED: Record<TypedStep, { label: string; keys: KeyboardKind }> = {
  num: { label: 'Number', keys: 'number and letters' },
  sur: { label: 'Last name', keys: 'letters' },
  name: { label: 'Your name', keys: 'letters' },
  dob: { label: 'Date of birth', keys: 'digits' },
  reason: { label: 'Reason for your visit', keys: 'letters' },
  phone: { label: 'Cell number', keys: 'digits' },
};
const isTyped = (step: Step): step is TypedStep => step in TYPED;

const written = (step: TypedStep, text: string) => {
  const t = text.trimStart().slice(0, LONGEST[step]);
  if (step === 'reason') return sentenceCase(t);
  return step === 'sur' || step === 'name' ? nameCase(t) : t;
};
const shown = (step: TypedStep, text: string) => (step === 'phone' ? phoneText(text) : step === 'dob' ? dobText(text) : text);

function asking(step: Step, court: boolean): { ask: string; hint: string } {
  switch (step) {
    case 'num': return court
      ? { ask: 'What Is Your Case\nOr Ticket Number?', hint: 'It is at the top of your court papers or your ticket.' }
      : { ask: 'What Is Your Check-In Code?', hint: 'It is on your booking message or in the Lyne app.' };
    case 'sur': return { ask: 'What Is Your Last Name?', hint: 'The name on your papers. It keeps your matter private.' };
    case 'name': return { ask: 'What Name Should We Call?', hint: 'Your first name is enough.' };
    case 'dob': return { ask: 'What Is Your Date Of Birth?', hint: 'The month, the day, then the year. You can skip this.' };
    case 'reason': return { ask: 'What Brings You In Today?', hint: 'A few words are enough. You can skip this.' };
    case 'tell': return { ask: 'How Should We Call You?', hint: 'Touch one.' };
    case 'phone': return { ask: 'What Is Your Cell Number?', hint: 'We text you when you are called.' };
    default: return { ask: '', hint: '' };
  }
}

/** Something typed in full that cannot be right. */
const wrongAsTyped = (step: Step, v: Visit): string => {
  if (step === 'phone' && v.phone.length === LONGEST.phone && !canText(v.phone)) {
    return 'Lyne texts Jamaican numbers only, starting 876 or 658. Go back to watch the screens.';
  }
  if (step === 'dob' && v.dob.length === LONGEST.dob && !dobToIso(v.dob)) {
    return 'That date does not look right. Type the month, the day, then the year, like 04 12 1988.';
  }
  return '';
};

function Top({ org, branch, title, large = false }: { org: string; branch: string; title?: string; large?: boolean }) {
  const u = useUnit();
  return (
    <View style={{ gap: u(4), paddingBottom: u(1.4) }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: u(4) }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <T size={4.8} ls={-0.025} lines={1}>{org}</T>
          {!!branch && <T size={3.2} w="semi" color={K.sub} lines={1}>{branch}</T>}
        </View>
        <Logo height={7} />
      </View>
      {!!title && (large
        ? <T size={13} lh={0.98} ls={-0.05} accessibilityRole="header">{title}</T>
        : <T size={8.6} lh={1} ls={-0.045} lines={1} accessibilityRole="header">{title}</T>)}
    </View>
  );
}

export default function KioskScreen() {
  const { kiosk: actor, unreachable, retrySession } = useAuth();
  const queryClient = useQueryClient();
  const branchId = actor?.branchId;
  const sector = actor?.terms?.sector;
  const court = sector === 'judiciary';
  const healthcare = sector === 'healthcare';
  const help = placeWords(sector).helpDesk;

  const [visit, setVisit] = useState<Visit>(RESTING);
  const [issued, setIssued] = useState<TicketWords | null>(null);
  const [error, setError] = useState('');
  const [opening, setOpening] = useState<string | null>(null);

  const servicesQuery = useQuery({
    queryKey: ['kiosk-services', branchId],
    queryFn: () => api.get<ServiceSummary[]>(`/services?branch_id=${branchId}`, false),
    enabled: Boolean(branchId),
    refetchInterval: REFRESH_MS,
    retry: false,
  });
  const lines = linesFrom(walkInServices(servicesQuery.data || [], court));
  const kinds = kindsOf(lines, court);

  /* Whether this branch can text: the provider is on and the manager switched it
     on. Asked again every few minutes, so turning texts on or off reaches the
     kiosk, which must never promise a text that will not come. */
  const smsStatus = useQuery({
    queryKey: ['sms-status', branchId],
    queryFn: () => api.get<{ branch?: boolean }>(`/sms/status?branch_id=${branchId}`),
    enabled: Boolean(branchId),
    refetchInterval: 5 * 60_000,
  });

  const placeFor = (v: Visit): Place => ({
    court, healthcare, texts: Boolean(smsStatus.data?.branch), questions: v.questions.length,
    listOnly: court && servicesQuery.data !== undefined && lines.length === 0,
  });
  const place = placeFor(visit);

  const rest = useCallback(() => { setVisit(RESTING); setIssued(null); setError(''); }, []);
  const startOver = () => { if (place.listOnly) rest(); else { setVisit(FRESH); setError(''); } };

  const sending = useRef(false);
  const send = useMutation({
    mutationFn: async (v: Visit): Promise<TicketWords> => {
      if (v.path === 'booked' && court) {
        const res = await api.post<{ ticket: KioskTicket; court?: KioskCourt | null; appointment?: KioskAppointment | null }>(
          '/sessions/check-in-by-reference', { reference: v.num, surname: v.sur.trim() },
        );
        return res.court ? courtTicket(res.ticket, res.court) : bookedTicket(res.ticket, res.appointment);
      }
      if (v.path === 'booked') {
        const res = await api.post<{ ticket: KioskTicket; appointment?: KioskAppointment | null }>('/sessions/check-in-by-code', { code: v.num });
        return bookedTicket(res.ticket, res.appointment);
      }
      const texted = v.tell === 'text' ? v.phone : null;
      const ticket = await api.post<KioskTicket>('/tickets/walk-in', {
        service_id: v.line?.id,
        guest_name: v.name.trim(),
        guest_phone: texted || undefined,
        sms_consent: texted ? true : undefined,
        guest_dob: dobToIso(v.dob) || undefined,
        visit_reason: v.reason.trim() || undefined,
        triage_answers: v.questions.length ? triagePayload(v.questions, v.answers) : undefined,
      });
      return lineTicket(ticket, v.line?.name || '', texted);
    },
    onSuccess: (words) => {
      haptics.success();
      setIssued(words);
      setVisit((v) => ({ ...v, step: 'ticket' }));
      queryClient.invalidateQueries({ queryKey: ['kiosk-services', branchId] });
    },
    onError: (caught: unknown) => {
      haptics.error();
      setError(isOffline(caught) || !(caught instanceof Error)
        ? `That did not reach us. Try again, or see ${help}.`
        : caught.message);
    },
    onSettled: () => { sending.current = false; },
  });

  /** Keep the answer and go on to the next question, or send when it was the last. */
  const goOn = (change: Partial<Visit> = {}) => {
    if (sending.current) return;
    const next = { ...visit, ...change, came: false };
    const to = stepAfter(next.step, next, placeFor(next));
    setError('');
    if (to === 'ticket') {
      sending.current = true;
      setVisit(next);
      send.mutate(next);
    } else setVisit({ ...next, step: to });
  };

  const goBack = () => {
    const to = stepBefore(visit.step, visit, place);
    setError('');
    if (to === 'standby') rest();
    else if (to === 'home') setVisit({ ...FRESH, line: visit.line });
    else setVisit({ ...visit, step: to });
  };

  const begin = () => {
    haptics.select();
    setVisit(place.listOnly ? { ...FRESH, came: true, path: 'booked', step: 'num' } : { ...FRESH, came: true });
  };

  const current = useRef(visit);
  current.current = visit;

  /** A line was touched. A hospital's department may have questions of its own to ask first. */
  const openLine = async (line: Line) => {
    haptics.select();
    if (!healthcare) { goOn({ path: 'line', line }); return; }
    setOpening(line.id);
    try {
      const detail = await queryClient.fetchQuery({
        queryKey: ['kiosk-service-detail', line.id],
        queryFn: () => api.get<{ triage_questions?: TriageQuestion[] }>(`/services/${line.id}`, false),
        staleTime: 60_000,
      });
      if (current.current === visit) goOn({ path: 'line', line, questions: detail.triage_questions || [], answers: {} });
    } catch {
      haptics.error();
      if (current.current === visit) setError(`We could not open ${line.name}. Touch it again, or see ${help}.`);
    } finally {
      setOpening(null);
    }
  };

  /* Nobody at the kiosk: a half-typed name or case number must not wait on the
     screen for the next person. */
  const lastTouch = useRef(Date.now());
  const [idleFor, setIdleFor] = useState(0);
  const touched = useCallback(() => { lastTouch.current = Date.now(); setIdleFor(0); }, []);
  const watching = visit.step !== 'standby' && visit.step !== 'ticket' && !send.isPending;
  useEffect(() => { touched(); }, [visit, watching, touched]);
  useInterval(() => {
    const idle = Math.floor((Date.now() - lastTouch.current) / 1000);
    if (idle >= (visit.step === 'home' ? IDLE_ASK : IDLE_CLEAR)) rest();
    else setIdleFor(idle);
  }, watching ? 1000 : null);

  /* Offline as the device sees it, or two reads of the lines in a row that never
     reached the server. One missed read is not worth stopping somebody for. */
  const deviceOffline = useIsOffline();
  const lost = visit.step !== 'ticket' && (deviceOffline || (
    servicesQuery.isError && isOffline(servicesQuery.error) && Date.now() - servicesQuery.dataUpdatedAt > LOST_AFTER_MS));

  if (!actor && unreachable) return <Stage><BackSoon onRetry={retrySession} /></Stage>;
  if (!actor) {
    return <Stage><View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator color={K.blue} size="large" /></View></Stage>;
  }
  const org = actor.businessName || 'Welcome';
  const branch = actor.branchName || '';

  if (lost) return <Stage><BackSoon org={org} branch={branch} help={help} onRetry={() => { void servicesQuery.refetch(); }} /></Stage>;
  if (visit.step === 'standby') return <Stage><Standby org={org} branch={branch} listOnly={place.listOnly} onBegin={begin} /></Stage>;
  if (visit.step === 'ticket' && issued) return <Stage><Page gap={3}><Top org={org} branch={branch} /><Ticket words={issued} onDone={rest} /></Page></Stage>;
  if (watching && visit.step !== 'home' && idleFor >= IDLE_ASK) {
    return <Stage><StillThere org={org} branch={branch} left={IDLE_CLEAR - idleFor} onStay={touched} onLeave={rest} /></Stage>;
  }

  return (
    <Stage>
      <View style={{ flex: 1 }} onStartShouldSetResponderCapture={() => { touched(); return false; }}>
        <Page gap={3}>{screen()}</Page>
      </View>
    </Stage>
  );

  function screen() {
    const { step, came } = visit;
    const unsure = lines.find((l) => l.unsure) || null;
    const Help = `${help.charAt(0).toUpperCase()}${help.slice(1)}`;
    const refused = !!error && <View accessibilityRole="alert"><T size={3.6} lh={1.35} w="bold" color={K.wrong}>{error}</T></View>;

    if (step === 'home') {
      return (
        <>
          <Arrive on={came}><Top org={org} branch={branch} title={kinds ? 'What Do You Need Today?' : 'Touch What You Need'} large={Boolean(kinds)} /></Arrive>
          <Arrive on={came} after={60}>
            <Expected
              slim={lines.length > ON_ONE}
              title={court ? 'I Have A Court Date' : 'I Have An Appointment'}
              note={court ? 'Check in with your case or ticket number' : 'Check in with your code'}
              onPress={() => { haptics.select(); goOn({ path: 'booked' }); }}
            />
          </Arrive>
          {refused}
          <Arrive on={came} after={140} style={{ flex: 1, minHeight: 0 }}>
            {lines.length === 0 ? (
              servicesQuery.data ? <Instead title={'No Lines Are Open\nRight Now'} body={`${Help} can help you.`} />
                : servicesQuery.isError ? (
                  <Instead
                    title={"We Can't Show The Lines\nRight Now"}
                    body={`${Help} can still add you to a line.`}
                    action={{ label: 'Try Again', busy: servicesQuery.isFetching, onPress: () => { void servicesQuery.refetch(); } }}
                  />
                ) : <TilesLoading />
            ) : kinds ? (
              <Kinds
                kinds={kinds} unsure={unsure} busyId={opening}
                onKind={(k) => { haptics.select(); goOn({ path: 'line', fromKind: true, kind: k.title }); }}
                onUnsure={openLine}
              />
            ) : <Tiles lines={lines} from={visit.line?.id} busyId={opening} onPick={openLine} />}
          </Arrive>
          {lines.length > 0 && !unsure && (Boolean(kinds) || lines.length <= ON_ONE) && <T size={3.4} w="semi" color={K.sub} lines={1}>{`Not sure? ${Help} can help.`}</T>}
        </>
      );
    }

    const nav = <BackAndOver onBack={goBack} onOver={startOver} disabled={send.isPending} />;
    const kind = kinds?.find((k) => k.title === visit.kind);
    if (step === 'pick') {
      return (
        <>
          <Top org={org} branch={branch} title="Touch What You Need" />
          {kind && <Kept icon={kind.icon} title={kind.title} note={kind.note} />}
          {refused}
          <Tiles lines={kind?.lines || lines} from={visit.line?.id} busyId={opening} onPick={openLine} />
          {nav}
        </>
      );
    }

    const line = lines.find((l) => l.id === visit.line?.id) || visit.line;
    const kept = visit.path === 'booked' || !line
      ? <Kept icon="date" title={court ? 'Court Date' : 'Appointment'} note={court ? 'Check in with your case or ticket number' : 'Check in with your code'} />
      : <Kept icon={line.icon} title={line.name} note={lineNote(line)} />;
    return (
      <>
        <Arrive on={came}><Top org={org} branch={branch} /></Arrive>
        <Arrive on={came} after={60}>{kept}</Arrive>
        <Arrive on={came} after={140} style={{ flex: 1, minHeight: 0 }}>{question()}</Arrive>
        {nav}
      </>
    );
  }

  function question() {
    const { step } = visit;
    if (!isTyped(step) && step !== 'tell') {
      const q = visit.questions[Number(step.slice(1))];
      const answer = (yes: boolean) => goOn({ answers: { ...visit.answers, [q.id]: yes } });
      return (
        <Panel ask={q.question} hint={q.detail || 'Touch one.'} error={error}>
          <Answers busyKey={send.isPending ? String(visit.answers[q.id]) : null} answers={[
            { key: 'true', icon: 'yes', title: 'Yes', chosen: visit.answers[q.id] === true, onPress: () => answer(true) },
            { key: 'false', icon: 'no', title: 'No', chosen: visit.answers[q.id] === false, onPress: () => answer(false) },
          ]} />
        </Panel>
      );
    }
    const words = asking(step, court);
    if (step === 'tell') {
      return (
        <Panel {...words} error={error}>
          <Answers busyKey={send.isPending ? visit.tell : null} answers={[
            { key: 'text', icon: 'text', title: 'Text Me', note: 'Wait nearby and we text you your call.', onPress: () => goOn({ tell: 'text' }) },
            { key: 'screen', icon: 'screen', title: "I'll Watch The Screens", note: 'Your name and number show in the lobby.', onPress: () => goOn({ tell: 'screen' }) },
          ]} />
        </Panel>
      );
    }
    const value = visit[step];
    const state = readiness(step, value);
    const last = isLastQuestion(step, visit, place);
    const type = (change: (text: string) => string) => {
      if (send.isPending) return;
      setError('');
      setVisit((v) => ({ ...v, came: false, [step]: written(step, change(v[step])) }));
    };
    return (
      <Panel {...words} error={error || wrongAsTyped(step, visit)}>
        <Typing
          label={TYPED[step].label}
          value={shown(step, value)}
          placeholder={step === 'dob' ? 'Month / Day / Year' : undefined}
          kind={TYPED[step].keys}
          next={last ? (visit.path === 'booked' ? 'Check In' : 'Get My Number') : state === 'skip' ? 'Skip This' : 'Continue'}
          ready={state !== 'not yet'}
          busy={send.isPending}
          onKey={(c) => type((t) => t + c)}
          onDelete={() => type((t) => t.slice(0, -1))}
          onNext={() => { if (state !== 'not yet') { haptics.press(); goOn(); } }}
        />
      </Panel>
    );
  }
}
