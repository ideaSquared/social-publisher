/** How long past its time an item is, in words: "Overdue by 3 days", "Overdue by 5 hours". */
export function overdueText(scheduledAt: string, now: number): string | null {
  const late = now - Date.parse(scheduledAt);
  if (late <= 0) return null;
  const hours = Math.floor(late / 3_600_000);
  if (hours < 1) return 'Overdue by less than 1 hour';
  if (hours < 24) return `Overdue by ${hours} ${hours === 1 ? 'hour' : 'hours'}`;
  const days = Math.floor(hours / 24);
  return `Overdue by ${days} ${days === 1 ? 'day' : 'days'}`;
}
