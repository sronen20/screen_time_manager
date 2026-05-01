# Security Specification - Screen Time Manager

## Data Invariants
1. A device turn can only be started if:
   - Nobody is using it ( `currentUser == null` ).
   - OR it is currently the user's turn ( `nextTurn == request.auth.uid` or matching name ).
2. `endTime` must be in the future when a turn starts.
3. Only the fields `currentUser`, `nextTurn`, and `endTime` should change during a "take" action.
4. `id` and `name` are immutable for devices.

## The Dirty Dozen Payloads
1. **Empty Take**: Starting a turn with `currentUser` as null.
2. **Identity Spoofing**: Alon starting a turn as Yaara.
3. **Turn Stealing**: Starting a turn when it's the other person's turn.
4. **Time Poisoning**: Setting `endTime` to 100 years in the future.
5. **Field Injection**: Adding a `isAdmin: true` field to a device document.
6. **Name Changing**: Attempting to rename "PC" to "Super PC".
7. **Negative Time**: Setting `endTime` to a past timestamp.
8. **Invalid User**: Setting `currentUser` to "Batman".
9. **Recursive Write**: Deeply nested data.
10. **ID Poisoning**: Writing to a device ID that is 1MB long.
11. **Bypassing Turn**: Yaara taking a turn when it is Alon's turn.
12. **Double Take**: Two people taking the same device simultaneously (handled by atomic operations/rules).

## Test Implementation Plan
We will use `firestore.rules` to enforce these constraints. Validation will check `request.resource.data` keys and values.
