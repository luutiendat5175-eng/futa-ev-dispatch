// Local mock Drive only. Never uses the production database or credentials.
process.env.PGLITE_MODULE = require.resolve('@electric-sql/pglite');
process.env.TEST_AUDIT_FIXES = '1';
process.env.TEST_OPERATING_PLANS = '1';
require('./test-early-proof-load.cjs');
