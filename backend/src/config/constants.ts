/** The single-user era's owner id. Requests now use the logged-in account; this remains only for
 *  the one-off migration (npm run migrate:assign-default) and legacy data. */
export const DEFAULT_USER_ID = 'default-user';
