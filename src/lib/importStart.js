export function dateKey(accountId) {
  if (!accountId) throw Error('Choose an account first.');
  return 'bank_import_start_' + accountId;
}

export function importStart(user,accountId) {
  const value = user?.user_metadata?.[dateKey(accountId)];
  if (value == null || value === '') return '';
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0,10) !== value) {
    throw Error('Choose a valid bank import date.');
  }
  return value;
}

export function fromDate(rows, start) {
  return start ? rows.filter(row => row.posted_on >= start) : rows;
}

export function displayDate(start) {
  return new Date(start).toLocaleDateString('en-US',{timeZone:'UTC',dateStyle:'long'});
}
