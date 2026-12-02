/** Domestic ordinary-equity sessions only; cross-border products use different schedules. */
export const SET_TRADING_HOURS_SOURCE = 'https://www.set.or.th/en/market/information/trading-procedure/trading-hours';
export const SET_HOLIDAY_SOURCE = 'https://www.set.or.th/en/about/event-calendar/holiday';

export type ThaiSessionPhase = 'CLOSED' | 'HOLIDAY' | 'CALENDAR_UNVERIFIED' | 'PREOPEN_MORNING' | 'OPENING_AUCTION_MORNING' | 'MORNING' | 'INTERMISSION' | 'PREOPEN_AFTERNOON' | 'OPENING_AUCTION_AFTERNOON' | 'AFTERNOON' | 'PRECLOSE' | 'CLOSING_AUCTION' | 'OFF_HOUR';

/** No exchange-open claim on a weekday without an explicitly supplied, covered holiday calendar. */
export function thaiSession(now: Date, calendar?: { from: string; through: string; holidays: readonly string[] }): { date: string; timezone: 'Asia/Bangkok'; phase: ThaiSessionPhase; continuousTrading: boolean; calendarVerified: boolean } {
  if (!Number.isFinite(now.getTime())) throw new Error('invalid time');
  const local = new Date(now.getTime() + 7 * 3_600_000), date = local.toISOString().slice(0, 10);
  const minutes = local.getUTCHours() * 60 + local.getUTCMinutes();
  const calendarVerified = Boolean(calendar && date >= calendar.from && date <= calendar.through);
  let phase: ThaiSessionPhase = 'CLOSED';
  if (local.getUTCDay() !== 0 && local.getUTCDay() !== 6) {
    if (!calendarVerified) phase = 'CALENDAR_UNVERIFIED';
    else if (calendar!.holidays.includes(date)) phase = 'HOLIDAY';
    else if (minutes >= 570 && minutes < 595) phase = 'PREOPEN_MORNING';
    else if (minutes >= 595 && minutes < 600) phase = 'OPENING_AUCTION_MORNING';
    else if (minutes >= 600 && minutes < 750) phase = 'MORNING';
    else if (minutes >= 750 && minutes < 810) phase = 'INTERMISSION';
    else if (minutes >= 810 && minutes < 835) phase = 'PREOPEN_AFTERNOON';
    else if (minutes >= 835 && minutes < 840) phase = 'OPENING_AUCTION_AFTERNOON';
    else if (minutes >= 840 && minutes < 990) phase = 'AFTERNOON';
    else if (minutes >= 990 && minutes < 995) phase = 'PRECLOSE';
    else if (minutes >= 995 && minutes < 1000) phase = 'CLOSING_AUCTION';
    else if (minutes >= 1000 && minutes < 1020) phase = 'OFF_HOUR';
  }
  return { date, timezone: 'Asia/Bangkok', phase, continuousTrading: phase === 'MORNING' || phase === 'AFTERNOON', calendarVerified };
}
