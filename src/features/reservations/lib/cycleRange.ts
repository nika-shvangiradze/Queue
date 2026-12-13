const months = [
  'იანვარი',
  'თებერვალი',
  'მარტი',
  'აპრილი',
  'მაისი',
  'ივნისი',
  'ივლისი',
  'აგვისტო',
  'სექტემბერი',
  'ოქტომბერი',
  'ნოემბერი',
  'დეკემბერი',
];

function dateParts(dateKey: string): { day: number; month: number; year: number } {
  return {
    day: Number(dateKey.slice(8, 10)),
    month: Number(dateKey.slice(5, 7)),
    year: Number(dateKey.slice(0, 4)),
  };
}

export function formatCycleRange(start: string, end: string): string {
  const from = dateParts(start);
  const to = dateParts(end);
  const fromMonth = months[from.month - 1] ?? '';
  const toMonth = months[to.month - 1] ?? '';
  if (from.year === to.year && from.month === to.month) {
    return `${from.day} – ${to.day} ${fromMonth}, ${from.year}`;
  }
  if (from.year === to.year) {
    return `${from.day} ${fromMonth} – ${to.day} ${toMonth}, ${from.year}`;
  }
  return `${from.day} ${fromMonth}, ${from.year} – ${to.day} ${toMonth}, ${to.year}`;
}
