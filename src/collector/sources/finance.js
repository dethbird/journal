// Finance is retired. Parser-only code is retained in src/legacy/financeParsers.js.
import { assertActiveSource } from '../eligibility.js';
export default async function collectFinance() { assertActiveSource('finance'); }
