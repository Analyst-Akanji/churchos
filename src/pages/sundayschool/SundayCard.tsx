import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/auth/AuthProvider';
import { supabase, q } from '@/lib/supabase';
import { withCache } from '@/lib/offline/cache';
import { weekNumber } from '@/lib/format';
import { Badge, Button } from '@/components/ui';
import { useToast } from '@/components/toast';
import { useActiveQuarter, useClasses } from './hooks';
import type { SsQuarter, SsSession } from '@/types/db';

// Everything here runs on Lagos time, so a phone with the wrong timezone cannot confuse it.
const lagosISO = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(d);
const utc = (iso: string) => new Date(`${iso}T00:00:00Z`);
const dayOfWeek = (iso: string) => utc(iso).getUTCDay();
const addDaysISO = (iso: string, n: number) => { const d = utc(iso); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

export default function SundayCard() {
  const a = useAuth();
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const quarter = useActiveQuarter();
  const classes = useClasses();

  // Re-check the date every minute so the card flips over at midnight without a refresh.
  const [today, setToday] = useState(lagosISO());
  useEffect(() => {
    const t = setInterval(() => setToday(lagosISO()), 60_000);
    return () => clearInterval(t);
  }, []);

  const isSunday = dayOfWeek(today) === 0;
  const sunday = isSunday ? today : addDaysISO(today, 7 - dayOfWeek(today));
  const daysAway = Math.round((utc(sunday).getTime() - utc(today).getTime()) / 86_400_000);
  const qr = quarter.data as SsQuarter | null;
  const inQuarter = !!qr && sunday >= qr.start_date && sunday <= qr.end_date;

  const myClassIds = new Set(a.classStaff.map((c) => c.class_id));
  const visible = (classes.data ?? []).filter((c) => a.isSsLead || myClassIds.has(c.id));

  const sessions = useQuery({
    queryKey: ['ss-day', qr?.id, sunday],
    enabled: !!qr && isSunday && inQuarter,
    queryFn: () => withCache(`ss-day:${qr!.id}:${sunday}`, () =>
      q<SsSession[]>(supabase.from('ss_sessions').select('*').eq('quarter_id', qr!.id).eq('session_date', sunday))),
  });
  const lesson = useQuery({
    queryKey: ['sunday-lesson', sunday],
    queryFn: async () => {
      try { return (await q<{ lesson_number: number | null; title: string }[]>(supabase.from('curriculum_lessons').select('lesson_number, title').eq('lesson_date', sunday)))[0] ?? null; }
      catch { return null; }
    },
  });

  const open = useMutation({
    mutationFn: async (classIds: string[]) => {
      const rows = classIds.map((class_id) => ({ assembly_id: a.assembly!.id, quarter_id: qr!.id, class_id, session_date: sunday, week_no: weekNumber(qr!.start_date, sunday), status: 'open' }));
      const { error } = await supabase.from('ss_sessions').upsert(rows, { onConflict: 'class_id,session_date', ignoreDuplicates: true });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { void qc.invalidateQueries(); },
    onError: (e) => toast.err(e instanceof Error ? e.message : 'Could not open Sunday school'),
  });

  const sessionByClass = new Map((sessions.data ?? []).map((s) => [s.class_id, s]));
  const unopened = visible.filter((c) => !sessionByClass.has(c.id));

  // On Sunday, open today's session for every class this person looks after. Tried once per Sunday.
  const tried = useRef('');
  useEffect(() => {
    if (!isSunday || !inQuarter || !sessions.isSuccess || unopened.length === 0 || tried.current === sunday) return;
    tried.current = sunday;
    open.mutate(unopened.map((c) => c.id));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSunday, inQuarter, sessions.isSuccess, unopened.length, sunday]);

  async function go(classId: string) {
    let s = sessionByClass.get(classId);
    if (!s) {
      await open.mutateAsync([classId]);
      s = (await q<SsSession[]>(supabase.from('ss_sessions').select('*').eq('class_id', classId).eq('session_date', sunday)))[0];
    }
    if (s) nav(`/app/sunday-school/sessions/${s.id}`);
  }

  if (!qr) return null;
  const month = utc(sunday).toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' });
  const dayNum = utc(sunday).getUTCDate();
  const longDate = utc(sunday).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });

  return (
    <div className="mb-4 flex flex-col gap-4 rounded-2xl border border-gray-200 bg-white p-4 shadow-sm sm:flex-row sm:items-center">
      <div className="flex items-center gap-4">
        <div className="w-16 shrink-0 overflow-hidden rounded-xl border border-gray-200 text-center shadow-sm" aria-hidden="true">
          <div className="bg-brand-700 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-white">{month}</div>
          <div className="py-1 font-serif text-2xl font-bold leading-none text-brand-900">{dayNum}</div>
        </div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-serif text-lg font-bold text-brand-900">{longDate}</span>
            {isSunday ? <Badge tone="green">Today</Badge> : <Badge>{daysAway === 1 ? 'Tomorrow' : `In ${daysAway} days`}</Badge>}
          </div>
          <div className="text-sm text-gray-600">
            {lesson.data ? `${lesson.data.lesson_number != null ? `Lesson ${lesson.data.lesson_number}: ` : ''}${lesson.data.title}` : 'No lesson entered for this Sunday yet'}
          </div>
          {!isSunday && <div className="text-xs text-gray-500">Sunday school opens automatically on Sunday.</div>}
          {isSunday && !inQuarter && <div className="text-xs text-gray-500">This Sunday is outside the active quarter's dates.</div>}
        </div>
      </div>

      {isSunday && inQuarter && visible.length > 0 && (
        <div className="flex flex-wrap gap-2 sm:ml-auto sm:justify-end">
          {visible.length === 1 ? (
            <Button onClick={() => void go(visible[0].id)} loading={open.isPending || sessions.isLoading}>Take attendance, {visible[0].name}</Button>
          ) : visible.map((c) => (
            <Button key={c.id} size="sm" variant={sessionByClass.has(c.id) ? 'secondary' : undefined} onClick={() => void go(c.id)} loading={open.isPending}>{c.name}</Button>
          ))}
        </div>
      )}
    </div>
  );
}
