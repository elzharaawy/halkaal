import { redirect } from 'react-router';

/** `/finance` opens the chart of accounts. */
export function loader() {
  return redirect('/finance/accounts');
}
