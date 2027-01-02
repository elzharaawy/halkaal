import { redirect } from 'react-router';

/** Settings > Second currency was a page of its own: links and bookmarks lead to its part of Taxes & currency. */
export const loader = () => redirect('/settings#second-currency');
