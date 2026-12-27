# Soroban Contract Call Simulation Preview

Issue #414 lets users review the predicted effects of a Soroban contract call
before their wallet asks them to sign. The preview is a **prediction only**.
It never claims that a call has been confirmed on-chain.

## Flow

1. Frontend calls `POST /api/contract-simulations` with the contract, method,
   arguments, network and connected wallet account.
2. Backend validates the request and the contract registration, runs the call
   through the configured Soroban RPC (`SOROBAN_RPC_URL`) using
   `simulateContractCall`, and builds a preview.
3. The preview is stored in `contract_simulations` with a fingerprint of the
   call parameters and a short expiry (`SOROBAN_SIMULATION_TTL_MS`, default
   5 minutes).
4. The UI shows network, contract, method, user-visible operation, expected
   state change and required signer(s).
5. Immediately before wallet signing, the UI calls
   `POST /api/contract-simulations/validate`. If the stored simulation is
   missing, failed, expired, or does not match the current contract, method,
   arguments or wallet account, signing stays blocked and the response
   explains the next step.

## API

### `POST /api/contract-simulations`

Request body:

```json
{
  "contractId": "C...",
  "method": "deposit",
  "args": [{ "type": "u64", "value": 42 }],
  "walletAccount": "G...",
  "network": "testnet"
}
```

Response (`201`):

```json
{
  "success": true,
  "data": {
    "simulation_id": 12,
    "network": "testnet",
    "contract_id": "C...",
    "method": "deposit",
    "operation": { "method": "deposit", "label": "Deposit funds into escrow", "args": [] },
    "state_change": {
      "supported": true,
      "summary": { "status": "Pending" },
      "note": "Predicted result of the call. It is not confirmed on-chain."
    },
    "required_signers": ["G..."],
    "fee_stroops": "1500",
    "success": true,
    "signing_allowed": true,
    "expires_at": "2026-12-23T12:10:00.000Z",
    "confirmed_on_chain": false
  }
}
```

A failed simulation still returns a preview, with `success: false`,
`signing_allowed: false`, and a `blocked` object containing `reason`,
`message` and `next_step`.

### `POST /api/contract-simulations/validate`

Request body: `{ "simulationId": 12, "contractId": "...", "method": "...", "args": [...], "walletAccount": "..." }`

Response (`200`):

```json
{
  "success": true,
  "data": {
    "valid": true,
    "signing_allowed": true,
    "reason": null,
    "message": null,
    "next_step": null,
    "confirmed_on_chain": false
  }
}
```

Invalid cases return `valid: false`, `signing_allowed: false` and a `reason`:
`simulation_missing`, `simulation_failed`, `simulation_expired`, or
`simulation_stale` (parameters or wallet account changed).

## Supported result decoding

Only plain, user-readable values are decoded (booleans, numbers, strings and
shallow arrays/objects). Deeper or binary values are marked as unsupported and
the UI tells the user to review the call in their wallet instead of guessing.

## Database

Migration `055_contract_simulations` adds the `contract_simulations` table.
Every row is a prediction: `confirmed_on_chain` is always `0`.
