// Money in HQ is always US dollars: integer cents in, "$1,234.56" out. Rules live in @tably/domain.
export { formatMinor as formatMoney, parseMajor, toMajor } from '@tably/domain';
