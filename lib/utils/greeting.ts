const GREETING_PERIODS: ReadonlyArray<{ beforeHour: number; greeting: string }> = [
  { beforeHour: 12, greeting: 'Good Morning' },
  { beforeHour: 16, greeting: 'Good Afternoon' },
  { beforeHour: 19, greeting: 'Good Evening' },
  { beforeHour: 24, greeting: 'Good Night' },
];

/**
 * Returns the time-of-day greeting for a 24-hour clock hour (0-23).
 * - 12:00 AM - 11:59 AM (0-11): Good Morning
 * - 12:00 PM - 3:59 PM  (12-15): Good Afternoon
 * - 4:00 PM - 6:59 PM   (16-18): Good Evening
 * - 7:00 PM - 11:59 PM  (19-23): Good Night
 */
export function getTimeGreeting(hour?: number): string {
  const rawHour =
    typeof hour === 'number' && Number.isFinite(hour)
      ? hour
      : new Date().getHours();
  const normalizedHour = ((Math.floor(rawHour) % 24) + 24) % 24;

  const match = GREETING_PERIODS.find((period) => normalizedHour < period.beforeHour);
  return match ? match.greeting : 'Good Night';
}

