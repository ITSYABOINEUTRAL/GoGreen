/** Delivery windows are stored in UTC and always shown in the farmer's own time zone (#336). */

function wallClock(ms, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ms));
  const get = (type) => Number(parts.find((part) => part.type === type).value);
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
}

/** Turns a datetime-local value, read as wall time in `timeZone`, into a UTC ISO string. */
export function zonedTimeToIso(local, timeZone) {
  const wall = Date.parse(`${local}Z`);
  if (!Number.isFinite(wall)) throw new Error('Enter a valid date and time.');
  let utc = wall;
  // The second pass corrects times whose offset differs from the first guess (DST changes).
  for (let i = 0; i < 2; i++) utc = wall - (wallClock(utc, timeZone) - utc);
  return new Date(utc).toISOString();
}

export function formatDeliveryWindow({ starts_at: startsAt, ends_at: endsAt, timezone }) {
  const start = new Date(startsAt);
  const end = new Date(endsAt);
  const timeZone = timezone || undefined;
  const day = new Intl.DateTimeFormat(undefined, { timeZone, weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' });
  const time = new Intl.DateTimeFormat(undefined, { timeZone, hour: '2-digit', minute: '2-digit' });
  const sameDay = day.format(start) === day.format(end);
  return `${day.format(start)}, ${time.format(start)} – ${sameDay ? '' : `${day.format(end)}, `}${time.format(end)}${timezone ? ` (${timezone})` : ''}`;
}

/** The slot of an order row, or '' when it has none or the slot was given back. */
export function orderDeliverySlot(order) {
  if (!order.delivery_window_starts_at || ['released', 'expired'].includes(order.delivery_slot_status)) return '';
  return formatDeliveryWindow({
    starts_at: order.delivery_window_starts_at,
    ends_at: order.delivery_window_ends_at,
    timezone: order.delivery_window_timezone,
  });
}
