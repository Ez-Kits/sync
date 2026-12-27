/** Stands in for your auth provider. Here a token is the user's name. */
export const verifyToken = (token: string) => ({
  principal: { uid: token },
  expiresAt: Date.now() + 3_600_000,
});
