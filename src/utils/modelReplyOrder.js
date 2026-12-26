// One ordering for every GET /model reply, shared by Settings and App. Claim at
// the moment the request is sent, not at the user's click: the last request sent
// sees the latest server state even if two switches were applied out of order.

let newest = 0

/** Returns a check that stays true until a later GET /model is sent. */
export function claimModelReply() {
  const ticket = ++newest
  return () => ticket === newest
}
