export const ACTIVITY_PROVIDERS = Object.freeze(['github', 'spotify', 'steam', 'email_bookmarks']);
export const collectorUserWhere = userId => ({
  ...(userId ? { id: userId } : {}),
  OR: [
    { connectedAccounts: { some: { status: 'active', provider: { in: [...ACTIVITY_PROVIDERS] } } } },
    { timelineUpload: { isNot: null } },
    { trelloSettings: { is: { enabled: true } } },
  ],
});
export function assertActiveSource(source) {
  if (source === 'finance') {
    const error = new Error('Finance collection is retired.');
    error.code = 'COLLECTOR_SOURCE_RETIRED';
    throw error;
  }
}
