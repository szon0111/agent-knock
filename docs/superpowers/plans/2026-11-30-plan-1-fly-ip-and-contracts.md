# Plan 1: Fly.io outbound IP and the KnockBond contracts — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build steps 1 and 2 of `CLAUDE.md`: a Fly.io app that reports its static outbound IP at `GET /api/ip`, and the `KnockBond` and `Vault` contracts with the full Foundry test list, deployed to HSK testnet 133.

**Architecture:** A minimal Bun and Hono server in the `server/` workspace, deployed to exactly one always-on Fly machine with an app-scoped egress IP. A Foundry project in `contracts/` holds `Vault` (CREATE2 per knock, sweepable only by `KnockBond`) and `KnockBond` (terms, delegates, deposits, outcomes, track records). The ABI is copied into `shared/abi/` for later plans.

**Tech Stack:** Bun 1.3.6, Hono 4, flyctl 0.5.19, Solidity 0.8.24, Foundry, OpenZeppelin Contracts v5.1.0.

**Spec:** `docs/superpowers/specs/2026-11-30-agent-knock-gaps-design.md` (sections 2, 3.8, 6.1, 6.2, 7) and `docs/SPEC.md` (Contract, Tests). Read both before starting.

**Later plans (not this one):** Plan 2 is the HSP module, the stand-in and the server knock flow (steps 3 to 5). Plan 3 is owners, the web app and the receiving agent (steps 6 to 8). Plan 4 is the sender side, MCP and the submission (steps 9 to 11).

## Global Constraints

- Solidity `0.8.24`, `evm_version = "paris"`.
- OpenZeppelin `ReentrancyGuard` is the storage version (`utils/ReentrancyGuard.sol`), not `ReentrancyGuardTransient`.
- `KnockBond` has no constructor arguments and no admin, pause or upgrade functions.
- EIP-712 domain: name `KnockBond`, version `1`.
- `knockId = keccak256(abi.encode(address owner, address payer, address token, uint256 amount, uint64 replyWindow, bytes32 messageHash, bytes32 nonce))`.
- Outcome functions pay only the stored amount and never read `balanceOf(this)`.
- No secrets in the repo, ever. Keys go in the git-ignored root `.env` and in Fly.io secrets. The repo becomes public and history is kept.
- Exactly one Fly machine: `auto_stop_machines = "off"`, `min_machines_running = 1`.
- HSK testnet: chain ID `133`, RPC `https://testnet.hsk.xyz`.

## Review Focus

1. **Boundary second at `replyBy`.** A reply or junk at exactly `replyBy` must work; `expire` at exactly `replyBy` must revert and work one second later. Test in Task 5.
2. **Delegate removed after signing.** A `replyBySig` signature from a delegate that the owner has since removed must be rejected. Test in Task 5.
3. **Zero amounts.** `setTerms` with `amountUsd = 0`, and `open` or `refundShort` with `amount = 0`, must revert, or a zero knock would open with no deposit. Tests in Tasks 3 and 4.
4. **Malformed signatures.** A 64-byte or empty signature must revert cleanly with no state change. Test in Task 3.
5. **IP lookup failure.** If the IP echo service is down, `GET /api/ip` must answer `502` and the process must stay up. Test in Task 1.

---

### Task 1: Fly.io app with `GET /api/ip` and a static egress IP

**Prerequisites:** flyctl is installed and logged in (checked 2026-11-30). The user has chosen the Fly organization (`personal` or `aobpro`) and accepts the cost of a static egress IP.

**Files:**
- Create: `package.json` (root, Bun workspaces)
- Create: `server/package.json`, `server/tsconfig.json`
- Create: `server/src/ip.ts`, `server/src/app.ts`, `server/src/index.ts`
- Test: `server/test/ip.test.ts`
- Create: `Dockerfile`, `.dockerignore`, `fly.toml`

**Interfaces:**
- Produces: `createApp(deps?: { fetcher?: Fetcher }): Hono` in `server/src/app.ts`. Later plans add routes to this function. `outboundIp(fetcher?: Fetcher): Promise<string>` in `server/src/ip.ts`.

- [ ] **Step 1: Create the workspace files**

`package.json`:
```json
{
  "name": "agent-knock",
  "private": true,
  "workspaces": ["server"]
}
```

`server/package.json`:
```json
{
  "name": "@agent-knock/server",
  "private": true,
  "type": "module",
  "scripts": {
    "start": "bun src/index.ts",
    "test": "bun test"
  }
}
```

`server/tsconfig.json`:
```json
{
  "compilerOptions": {
    "target": "ESNext",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "skipLibCheck": true,
    "types": ["bun-types"]
  }
}
```

Run: `cd server && bun add hono && bun add -d bun-types typescript`
Expected: `bun.lock` is created at the repo root.

- [ ] **Step 2: Write the failing test**

`server/test/ip.test.ts`:
```ts
import { describe, expect, test } from "bun:test";
import { createApp } from "../src/app";

const ok = (body: unknown) => async () => new Response(JSON.stringify(body), { status: 200 });

describe("GET /api/ip", () => {
  test("returns the outbound IP", async () => {
    const app = createApp({ fetcher: ok({ ip: "203.0.113.7" }) });
    const res = await app.request("/api/ip");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ip: "203.0.113.7" });
  });

  test("answers 502 when the echo service fails", async () => {
    const app = createApp({ fetcher: async () => new Response("down", { status: 503 }) });
    const res = await app.request("/api/ip");
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "ip_lookup_failed" });
  });

  test("answers 502 when the echo service throws", async () => {
    const app = createApp({ fetcher: async () => { throw new Error("network"); } });
    const res = await app.request("/api/ip");
    expect(res.status).toBe(502);
  });

  test("answers 502 when the body has no ip", async () => {
    const app = createApp({ fetcher: ok({ nope: 1 }) });
    const res = await app.request("/api/ip");
    expect(res.status).toBe(502);
  });
});
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `cd server && bun test`
Expected: FAIL with `Cannot find module '../src/app'`.

- [ ] **Step 4: Write the implementation**

`server/src/ip.ts`:
```ts
export type Fetcher = (url: string) => Promise<Response>;

const ECHO_URL = "https://api.ipify.org?format=json";

export async function outboundIp(fetcher: Fetcher = fetch): Promise<string> {
  const res = await fetcher(ECHO_URL);
  if (!res.ok) throw new Error(`ip lookup failed: ${res.status}`);
  const body = (await res.json()) as { ip?: unknown };
  if (typeof body.ip !== "string") throw new Error("ip lookup returned no ip");
  return body.ip;
}
```

`server/src/app.ts`:
```ts
import { Hono } from "hono";
import { outboundIp, type Fetcher } from "./ip";

export function createApp(deps: { fetcher?: Fetcher } = {}): Hono {
  const app = new Hono();

  app.get("/api/ip", async (c) => {
    try {
      return c.json({ ip: await outboundIp(deps.fetcher) });
    } catch {
      return c.json({ error: "ip_lookup_failed" }, 502);
    }
  });

  return app;
}
```

`server/src/index.ts`:
```ts
import { createApp } from "./app";

const app = createApp();

export default {
  port: Number(process.env.PORT ?? 3000),
  fetch: app.fetch,
};
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cd server && bun test`
Expected: 4 pass, 0 fail.

- [ ] **Step 6: Run it locally**

Run: `cd server && bun start` in one shell, then `curl -s localhost:3000/api/ip` in another.
Expected: `{"ip":"<this Mac's public IP>"}`. Stop the server.

- [ ] **Step 7: Add the container and Fly files**

`Dockerfile`:
```dockerfile
FROM oven/bun:1.3.6
WORKDIR /app
COPY package.json bun.lock ./
COPY server/package.json server/
RUN bun install --frozen-lockfile --production
COPY server server
ENV PORT=3000
EXPOSE 3000
CMD ["bun", "server/src/index.ts"]
```

`.dockerignore`:
```
.git
.env
.env.*
node_modules
contracts
docs
```

`fly.toml`:
```toml
app = "agent-knock"
primary_region = "nrt"

[http_service]
  internal_port = 3000
  force_https = true
  auto_stop_machines = "off"
  auto_start_machines = true
  min_machines_running = 1

[[vm]]
  size = "shared-cpu-1x"
  memory = "512mb"
```

- [ ] **Step 8: Commit**

```bash
git add package.json bun.lock server Dockerfile .dockerignore fly.toml
git commit -m "feat(server): GET /api/ip and Fly.io config"
```

- [ ] **Step 9: Create the app and deploy one machine**

Run: `fly apps create agent-knock --org <the org the user chose>`
If the name is taken, use `agent-knock-hsp`, and change `app` in `fly.toml` to match.

Run: `fly deploy --ha=false`
Expected: one machine in `nrt`, state `started`. Check with `fly machines list`.

- [ ] **Step 10: Allocate the static egress IP**

Run: `fly ips allocate-egress --region nrt`
Expected: a pair of egress addresses (IPv4 and IPv6). Write down the IPv4 address.

Run: `fly machines restart` (so the machine uses the new egress IP), then `curl -s https://agent-knock.fly.dev/api/ip`
Expected: the IPv4 address from the previous command. If it differs, stop and report; do not send any IP to HSP.

- [ ] **Step 11: Commit the final app name if it changed**

```bash
git add fly.toml && git commit -m "chore(fly): set app name" || true
```

The user then sends the IPv4 address to HSP for the allowlist. That is a message to a third party, so the user sends it, not the agent.

---

### Task 2: Foundry project, token mocks, `Vault`, and knock addressing

**Prerequisites:** Foundry is installed: `curl -L https://foundry.paradigm.xyz | bash`, then `foundryup`. Check with `forge --version`.

**Files:**
- Create: `contracts/foundry.toml`, `contracts/remappings.txt`
- Create: `contracts/src/Vault.sol`, `contracts/src/KnockBond.sol`
- Create: `contracts/test/mocks/Tokens.sol`, `contracts/test/Base.t.sol`
- Test: `contracts/test/Addressing.t.sol`

**Interfaces:**
- Produces: `Vault.sweep(IERC20 token, address to) returns (uint256)`; `KnockBond.knockIdOf(address,address,address,uint256,uint64,bytes32,bytes32) returns (bytes32)`; `KnockBond.depositAddress(bytes32) returns (address)`; `KnockBond.hashTypedData(bytes32 structHash) returns (bytes32)`; the `Base` test contract with helpers `_id`, `_openDefault`, `_sign`.

- [ ] **Step 1: Initialise the project**

Run:
```bash
mkdir -p contracts && cd contracts
forge init --no-git --force .
rm -f src/Counter.sol test/Counter.t.sol script/Counter.s.sol
forge install --no-git OpenZeppelin/openzeppelin-contracts@v5.1.0
```

Flag names differ between Foundry versions and were not checked against the installed version. If a flag is rejected, read `forge init --help` and `forge install --help` and use the equivalent. The result must be `lib/forge-std` and `lib/openzeppelin-contracts` (at tag v5.1.0) with no nested `.git` folders.

`contracts/foundry.toml`:
```toml
[profile.default]
src = "src"
out = "out"
libs = ["lib"]
solc = "0.8.24"
evm_version = "paris"
optimizer = true
optimizer_runs = 200

[fuzz]
runs = 512

[invariant]
runs = 128
depth = 64
fail_on_revert = false

[rpc_endpoints]
hsk_testnet = "https://testnet.hsk.xyz"
hsk_mainnet = "https://mainnet.hsk.xyz"
```

`contracts/remappings.txt`:
```
@openzeppelin/contracts/=lib/openzeppelin-contracts/contracts/
forge-std/=lib/forge-std/src/
```

- [ ] **Step 2: Write the token mocks**

`contracts/test/mocks/Tokens.sol`:
```solidity
// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

contract MockERC20 is ERC20 {
    uint8 private immutable _dec;

    constructor(string memory n, string memory s, uint8 d) ERC20(n, s) {
        _dec = d;
    }

    function decimals() public view override returns (uint8) {
        return _dec;
    }

    function mint(address to, uint256 v) external {
        _mint(to, v);
    }
}

/// USDT-style: transfer and transferFrom return nothing.
contract NoReturnToken {
    mapping(address => uint256) public balanceOf;
    uint8 public constant decimals = 6;

    function mint(address to, uint256 v) external {
        balanceOf[to] += v;
    }

    function transfer(address to, uint256 v) external {
        balanceOf[msg.sender] -= v;
        balanceOf[to] += v;
    }

    function transferFrom(address from, address to, uint256 v) external {
        balanceOf[from] -= v;
        balanceOf[to] += v;
    }
}

/// Burns 1% of every transfer between two non-zero addresses.
contract FeeToken is ERC20 {
    constructor() ERC20("Fee", "FEE") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 v) external {
        _mint(to, v);
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from == address(0) || to == address(0)) {
            super._update(from, to, value);
            return;
        }
        uint256 fee = value / 100;
        super._update(from, to, value - fee);
        super._update(from, address(0), fee);
    }
}
```

- [ ] **Step 3: Write `Vault`**

`contracts/src/Vault.sol`:
```solidity
// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// One per knock, deployed by KnockBond with CREATE2 and the knock ID as salt.
contract Vault {
    using SafeERC20 for IERC20;

    address public immutable bond = msg.sender;

    error NotBond();

    function sweep(IERC20 token, address to) external returns (uint256 amount) {
        if (msg.sender != bond) revert NotBond();
        amount = token.balanceOf(address(this));
        if (amount > 0) token.safeTransfer(to, amount);
    }
}
```

- [ ] **Step 4: Write the `KnockBond` skeleton with addressing**

`contracts/src/KnockBond.sol`:
```solidity
// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Vault} from "./Vault.sol";

contract KnockBond is EIP712, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum State { None, Held, Refunded, Forfeited }

    struct Terms { uint64 amountUsd; uint64 replyWindow; bool active; }
    struct Knock { address owner; address payer; address token; uint256 amount; uint64 replyBy; State state; }
    struct Record { uint64 replied; uint64 junked; uint64 expired; }

    bytes32 public constant SET_TERMS_TYPEHASH = keccak256(
        "SetTerms(address owner,uint64 amountUsd,uint64 replyWindow,bool active,uint256 nonce,uint256 deadline)"
    );
    bytes32 public constant SET_DELEGATE_TYPEHASH =
        keccak256("SetDelegate(address owner,address delegate,uint256 nonce,uint256 deadline)");
    bytes32 public constant REPLY_TYPEHASH = keccak256("Reply(bytes32 knockId,bytes32 replyHash)");
    bytes32 public constant JUNK_TYPEHASH = keccak256("Junk(bytes32 knockId)");

    bytes32 public immutable vaultCodeHash = keccak256(type(Vault).creationCode);

    mapping(address => Terms) private _terms;
    mapping(address => address) public delegateOf;
    mapping(address => uint256) public nonces;
    mapping(bytes32 => Knock) public knocks;
    mapping(address => Record) private _records;

    event TermsSet(address indexed owner, uint64 amountUsd, uint64 replyWindow, bool active);
    event DelegateSet(address indexed owner, address delegate);
    event Opened(bytes32 indexed knockId, address indexed owner, address indexed payer, address token, uint256 amount, uint64 replyBy);
    event Replied(bytes32 indexed knockId, bytes32 replyHash, address by);
    event Junked(bytes32 indexed knockId);
    event Expired(bytes32 indexed knockId);
    event Rescued(bytes32 indexed knockId, uint256 amount);
    event RefundedShort(bytes32 indexed knockId, uint256 amount);

    error ZeroAmount();
    error ZeroAddress();
    error SignatureExpired();
    error BadSignature();
    error BadState();
    error ShortDeposit();
    error NotShort();
    error NotAuthorized();
    error WindowClosed();
    error TooEarly();
    error NothingToRescue();

    constructor() EIP712("KnockBond", "1") {}

    // ---------- views ----------

    function knockIdOf(
        address owner,
        address payer,
        address token,
        uint256 amount,
        uint64 replyWindow,
        bytes32 messageHash,
        bytes32 nonce
    ) public pure returns (bytes32) {
        return keccak256(abi.encode(owner, payer, token, amount, replyWindow, messageHash, nonce));
    }

    function depositAddress(bytes32 knockId) public view returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), knockId, vaultCodeHash)))));
    }

    /// The EIP-712 digest for a struct hash under this contract's domain. For clients and tests.
    function hashTypedData(bytes32 structHash) external view returns (bytes32) {
        return _hashTypedDataV4(structHash);
    }

    // ---------- internal ----------

    function _vault(bytes32 knockId) internal returns (Vault) {
        address a = depositAddress(knockId);
        if (a.code.length == 0) new Vault{salt: knockId}();
        return Vault(a);
    }
}
```

- [ ] **Step 5: Write the shared test base**

`contracts/test/Base.t.sol`:
```solidity
// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {KnockBond} from "../src/KnockBond.sol";
import {MockERC20} from "./mocks/Tokens.sol";

abstract contract Base is Test {
    KnockBond internal bond;
    MockERC20 internal usdc;

    uint256 internal constant OWNER_PK = 0xA11CE;
    uint256 internal constant DELEGATE_PK = 0xDE1E6;
    uint256 internal constant STRANGER_PK = 0xBAD;
    address internal owner;
    address internal delegateAddr;
    address internal stranger;
    address internal payer = makeAddr("payer");

    uint64 internal constant WINDOW = 300;
    uint256 internal constant AMOUNT = 1_000_000;
    bytes32 internal constant MSG = keccak256("hello");
    bytes32 internal constant NONCE = bytes32(uint256(1));

    function setUp() public virtual {
        bond = new KnockBond();
        usdc = new MockERC20("USD Coin", "USDC", 6);
        owner = vm.addr(OWNER_PK);
        delegateAddr = vm.addr(DELEGATE_PK);
        stranger = vm.addr(STRANGER_PK);
    }

    function _id(address token, uint256 amount) internal view returns (bytes32) {
        return bond.knockIdOf(owner, payer, token, amount, WINDOW, MSG, NONCE);
    }

    function _openDefault() internal returns (bytes32 id) {
        id = _id(address(usdc), AMOUNT);
        usdc.mint(bond.depositAddress(id), AMOUNT);
        bond.open(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE);
    }

    function _sign(uint256 pk, bytes32 structHash) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, bond.hashTypedData(structHash));
        return abi.encodePacked(r, s, v);
    }
}
```

- [ ] **Step 6: Write the failing addressing tests**

`contracts/test/Addressing.t.sol`:
```solidity
// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Base} from "./Base.t.sol";
import {Vault} from "../src/Vault.sol";
import {MockERC20} from "./mocks/Tokens.sol";

contract AddressingTest is Base {
    function test_knockIdOf_matchesAbiEncode() public view {
        bytes32 expected = keccak256(abi.encode(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE));
        assertEq(_id(address(usdc), AMOUNT), expected);
    }

    function test_depositAddress_isCreate2OfVault() public view {
        bytes32 id = _id(address(usdc), AMOUNT);
        address expected = vm.computeCreate2Address(id, keccak256(type(Vault).creationCode), address(bond));
        assertEq(bond.depositAddress(id), expected);
    }

    function test_anyChangedTerm_givesDifferentAddressWithNoFunds() public {
        bytes32 id = _id(address(usdc), AMOUNT);
        usdc.mint(bond.depositAddress(id), AMOUNT);
        bytes32[6] memory others = [
            bond.knockIdOf(stranger, payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE),
            bond.knockIdOf(owner, stranger, address(usdc), AMOUNT, WINDOW, MSG, NONCE),
            bond.knockIdOf(owner, payer, address(0xBEEF), AMOUNT, WINDOW, MSG, NONCE),
            bond.knockIdOf(owner, payer, address(usdc), AMOUNT + 1, WINDOW, MSG, NONCE),
            bond.knockIdOf(owner, payer, address(usdc), AMOUNT, WINDOW + 1, MSG, NONCE),
            bond.knockIdOf(owner, payer, address(usdc), AMOUNT, WINDOW, keccak256("other"), NONCE)
        ];
        for (uint256 i; i < others.length; i++) {
            address a = bond.depositAddress(others[i]);
            assertTrue(a != bond.depositAddress(id));
            assertEq(usdc.balanceOf(a), 0);
        }
        bytes32 otherNonce = bond.knockIdOf(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, bytes32(uint256(2)));
        assertEq(usdc.balanceOf(bond.depositAddress(otherNonce)), 0);
    }

    function test_vaultSweep_onlyBond() public {
        Vault v = new Vault(); // bond = this test contract
        MockERC20 t = new MockERC20("T", "T", 6);
        t.mint(address(v), 5);
        vm.prank(stranger);
        vm.expectRevert(Vault.NotBond.selector);
        v.sweep(t, stranger);
        assertEq(v.sweep(t, stranger), 5);
        assertEq(t.balanceOf(stranger), 5);
    }
}
```

- [ ] **Step 7: Run the tests**

Run: `cd contracts && forge test --match-contract AddressingTest -vv`
Expected: 4 pass. (The skeleton from Step 4 already implements these views; if any fail, fix the skeleton, not the test.)

- [ ] **Step 8: Commit**

```bash
git add contracts
git commit -m "feat(contracts): Vault, knock ID and deposit address"
```

---

### Task 3: Terms, delegates and their signed versions

**Files:**
- Modify: `contracts/src/KnockBond.sol` (add the functions below inside the contract, before `// ---------- internal ----------`)
- Test: `contracts/test/Terms.t.sol`

**Interfaces:**
- Produces: `setTerms(uint64,uint64,bool)`, `setDelegate(address)`, `setTermsBySig(address owner,uint64 amountUsd,uint64 replyWindow,bool active,uint256 deadline,bytes signature)`, `setDelegateBySig(address owner,address delegate,uint256 deadline,bytes signature)`, `termsOf(address) returns (uint64 amountUsd, uint64 replyWindow, bool active)`, `nonces(address) returns (uint256)`.

- [ ] **Step 1: Write the failing tests**

`contracts/test/Terms.t.sol`:
```solidity
// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Base} from "./Base.t.sol";
import {KnockBond} from "../src/KnockBond.sol";

contract TermsTest is Base {
    uint256 internal constant DEADLINE = 1 days;

    function _termsSig(uint256 pk, address who, uint64 usd, uint64 win, bool active, uint256 nonce, uint256 deadline)
        internal view returns (bytes memory)
    {
        return _sign(pk, keccak256(abi.encode(bond.SET_TERMS_TYPEHASH(), who, usd, win, active, nonce, deadline)));
    }

    function _delegateSig(uint256 pk, address who, address d, uint256 nonce, uint256 deadline)
        internal view returns (bytes memory)
    {
        return _sign(pk, keccak256(abi.encode(bond.SET_DELEGATE_TYPEHASH(), who, d, nonce, deadline)));
    }

    function test_setTerms_changesOnlyCallersEntry() public {
        vm.prank(owner);
        bond.setTerms(100, 300, true);
        (uint64 usd, uint64 win, bool active) = bond.termsOf(owner);
        assertEq(usd, 100); assertEq(win, 300); assertTrue(active);
        (usd, win, active) = bond.termsOf(stranger);
        assertEq(usd, 0); assertEq(win, 0); assertFalse(active);
    }

    function test_setTerms_zeroAmountReverts() public {
        vm.prank(owner);
        vm.expectRevert(KnockBond.ZeroAmount.selector);
        bond.setTerms(0, 300, true);
    }

    function test_setDelegate_changesOnlyCallersEntry_andZeroRemoves() public {
        vm.prank(owner);
        bond.setDelegate(delegateAddr);
        assertEq(bond.delegateOf(owner), delegateAddr);
        assertEq(bond.delegateOf(stranger), address(0));
        vm.prank(owner);
        bond.setDelegate(address(0));
        assertEq(bond.delegateOf(owner), address(0));
    }

    function test_setTermsBySig_relayedByAnyone() public {
        bytes memory sig = _termsSig(OWNER_PK, owner, 100, 300, true, 0, DEADLINE);
        vm.prank(stranger);
        bond.setTermsBySig(owner, 100, 300, true, DEADLINE, sig);
        (uint64 usd,,) = bond.termsOf(owner);
        assertEq(usd, 100);
        assertEq(bond.nonces(owner), 1);
        (usd,,) = bond.termsOf(stranger);
        assertEq(usd, 0);
    }

    function test_setTermsBySig_replayReverts() public {
        bytes memory sig = _termsSig(OWNER_PK, owner, 100, 300, true, 0, DEADLINE);
        bond.setTermsBySig(owner, 100, 300, true, DEADLINE, sig);
        vm.expectRevert(KnockBond.BadSignature.selector);
        bond.setTermsBySig(owner, 100, 300, true, DEADLINE, sig);
    }

    function test_setTermsBySig_wrongSignerReverts() public {
        bytes memory sig = _termsSig(STRANGER_PK, owner, 100, 300, true, 0, DEADLINE);
        vm.expectRevert(KnockBond.BadSignature.selector);
        bond.setTermsBySig(owner, 100, 300, true, DEADLINE, sig);
    }

    function test_setTermsBySig_expiredReverts() public {
        bytes memory sig = _termsSig(OWNER_PK, owner, 100, 300, true, 0, DEADLINE);
        vm.warp(DEADLINE + 1);
        vm.expectRevert(KnockBond.SignatureExpired.selector);
        bond.setTermsBySig(owner, 100, 300, true, DEADLINE, sig);
    }

    function test_setDelegateBySig_works_andChangesOnlySigner() public {
        bytes memory sig = _delegateSig(OWNER_PK, owner, delegateAddr, 0, DEADLINE);
        bond.setDelegateBySig(owner, delegateAddr, DEADLINE, sig);
        assertEq(bond.delegateOf(owner), delegateAddr);
        assertEq(bond.delegateOf(stranger), address(0));
        assertEq(bond.nonces(owner), 1);
    }

    function test_noncesShared_termsThenDelegate() public {
        bond.setTermsBySig(owner, 100, 300, true, DEADLINE, _termsSig(OWNER_PK, owner, 100, 300, true, 0, DEADLINE));
        bytes memory stale = _delegateSig(OWNER_PK, owner, delegateAddr, 0, DEADLINE);
        vm.expectRevert(KnockBond.BadSignature.selector);
        bond.setDelegateBySig(owner, delegateAddr, DEADLINE, stale);
        bond.setDelegateBySig(owner, delegateAddr, DEADLINE, _delegateSig(OWNER_PK, owner, delegateAddr, 1, DEADLINE));
        assertEq(bond.delegateOf(owner), delegateAddr);
    }

    function test_signatureForOtherContractRejected() public {
        KnockBond other = new KnockBond();
        bytes memory sig = _termsSig(OWNER_PK, owner, 100, 300, true, 0, DEADLINE);
        vm.expectRevert(KnockBond.BadSignature.selector);
        other.setTermsBySig(owner, 100, 300, true, DEADLINE, sig);
    }

    function test_signatureForOtherChainRejected() public {
        bytes memory sig = _termsSig(OWNER_PK, owner, 100, 300, true, 0, DEADLINE);
        vm.chainId(999);
        vm.expectRevert(KnockBond.BadSignature.selector);
        bond.setTermsBySig(owner, 100, 300, true, DEADLINE, sig);
    }

    function test_malformedSignaturesRevert() public {
        bytes memory sig = _termsSig(OWNER_PK, owner, 100, 300, true, 0, DEADLINE);
        bytes memory short64 = new bytes(64);
        for (uint256 i; i < 64; i++) short64[i] = sig[i];
        vm.expectRevert();
        bond.setTermsBySig(owner, 100, 300, true, DEADLINE, short64);
        vm.expectRevert();
        bond.setTermsBySig(owner, 100, 300, true, DEADLINE, "");
        assertEq(bond.nonces(owner), 0);
    }
}
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd contracts && forge test --match-contract TermsTest`
Expected: compile error, `Member "setTerms" not found`.

- [ ] **Step 3: Write the implementation**

Add to `contracts/src/KnockBond.sol`, inside the contract, after `hashTypedData`:
```solidity
    function termsOf(address owner) external view returns (uint64 amountUsd, uint64 replyWindow, bool active) {
        Terms memory t = _terms[owner];
        return (t.amountUsd, t.replyWindow, t.active);
    }

    // ---------- terms and delegates ----------

    function setTerms(uint64 amountUsd, uint64 replyWindow, bool active) external {
        _setTerms(msg.sender, amountUsd, replyWindow, active);
    }

    function setDelegate(address delegate) external {
        _setDelegate(msg.sender, delegate);
    }

    function setTermsBySig(
        address owner,
        uint64 amountUsd,
        uint64 replyWindow,
        bool active,
        uint256 deadline,
        bytes calldata signature
    ) external {
        if (block.timestamp > deadline) revert SignatureExpired();
        bytes32 structHash =
            keccak256(abi.encode(SET_TERMS_TYPEHASH, owner, amountUsd, replyWindow, active, nonces[owner], deadline));
        if (ECDSA.recover(_hashTypedDataV4(structHash), signature) != owner) revert BadSignature();
        nonces[owner]++;
        _setTerms(owner, amountUsd, replyWindow, active);
    }

    function setDelegateBySig(address owner, address delegate, uint256 deadline, bytes calldata signature) external {
        if (block.timestamp > deadline) revert SignatureExpired();
        bytes32 structHash = keccak256(abi.encode(SET_DELEGATE_TYPEHASH, owner, delegate, nonces[owner], deadline));
        if (ECDSA.recover(_hashTypedDataV4(structHash), signature) != owner) revert BadSignature();
        nonces[owner]++;
        _setDelegate(owner, delegate);
    }
```

Add inside `// ---------- internal ----------`:
```solidity
    function _setTerms(address owner, uint64 amountUsd, uint64 replyWindow, bool active) internal {
        if (amountUsd == 0) revert ZeroAmount();
        _terms[owner] = Terms(amountUsd, replyWindow, active);
        emit TermsSet(owner, amountUsd, replyWindow, active);
    }

    function _setDelegate(address owner, address delegate) internal {
        delegateOf[owner] = delegate;
        emit DelegateSet(owner, delegate);
    }
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd contracts && forge test --match-contract TermsTest -vv`
Expected: 12 pass. `ECDSA.recover` reverts with `ECDSAInvalidSignatureLength` on 64-byte and empty input, which the `vm.expectRevert()` lines accept.

- [ ] **Step 5: Commit**

```bash
git add contracts
git commit -m "feat(contracts): terms and delegates, with signed relay versions"
```

---

### Task 4: `open`, `refundShort` and `rescue`

**Files:**
- Modify: `contracts/src/KnockBond.sol`
- Test: `contracts/test/Deposits.t.sol`

**Interfaces:**
- Produces: `open(address owner,address payer,address token,uint256 amount,uint64 replyWindow,bytes32 messageHash,bytes32 nonce) returns (bytes32 knockId)`; `refundShort(...same 7...)`; `rescue(bytes32 knockId)`; `knocks(bytes32) returns (address owner,address payer,address token,uint256 amount,uint64 replyBy,uint8 state)`.

- [ ] **Step 1: Write the failing tests**

`contracts/test/Deposits.t.sol`:
```solidity
// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Base} from "./Base.t.sol";
import {KnockBond} from "../src/KnockBond.sol";
import {NoReturnToken, FeeToken} from "./mocks/Tokens.sol";

contract DepositsTest is Base {
    function _state(bytes32 id) internal view returns (KnockBond.State s) {
        (,,,,, s) = bond.knocks(id);
    }

    function test_open_fullDeposit_setsHeldAndReplyBy() public {
        vm.warp(1000);
        bytes32 id = _openDefault();
        (address o, address p, address t, uint256 amt, uint64 replyBy, KnockBond.State s) = bond.knocks(id);
        assertEq(o, owner); assertEq(p, payer); assertEq(t, address(usdc));
        assertEq(amt, AMOUNT);
        assertEq(replyBy, 1000 + WINDOW);
        assertEq(uint8(s), uint8(KnockBond.State.Held));
        assertEq(usdc.balanceOf(address(bond)), AMOUNT);
    }

    function test_open_surplusIsStored() public {
        bytes32 id = _id(address(usdc), AMOUNT);
        usdc.mint(bond.depositAddress(id), AMOUNT + 7);
        bond.open(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE);
        (,,, uint256 amt,,) = bond.knocks(id);
        assertEq(amt, AMOUNT + 7);
    }

    function test_open_tooLittleReverts() public {
        bytes32 id = _id(address(usdc), AMOUNT);
        usdc.mint(bond.depositAddress(id), AMOUNT - 1);
        vm.expectRevert(KnockBond.ShortDeposit.selector);
        bond.open(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE);
    }

    function test_open_twiceReverts() public {
        _openDefault();
        vm.expectRevert(KnockBond.BadState.selector);
        bond.open(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE);
    }

    function test_open_zeroAmountOrAddressReverts() public {
        vm.expectRevert(KnockBond.ZeroAmount.selector);
        bond.open(owner, payer, address(usdc), 0, WINDOW, MSG, NONCE);
        vm.expectRevert(KnockBond.ZeroAddress.selector);
        bond.open(address(0), payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE);
        vm.expectRevert(KnockBond.ZeroAddress.selector);
        bond.open(owner, address(0), address(usdc), AMOUNT, WINDOW, MSG, NONCE);
    }

    function test_open_noReturnTokenWorks() public {
        NoReturnToken t = new NoReturnToken();
        bytes32 id = _id(address(t), AMOUNT);
        t.mint(bond.depositAddress(id), AMOUNT);
        bond.open(owner, payer, address(t), AMOUNT, WINDOW, MSG, NONCE);
        assertEq(t.balanceOf(address(bond)), AMOUNT);
        assertEq(uint8(_state(id)), uint8(KnockBond.State.Held));
    }

    function test_feeToken_shortOpenReverts_refundShortSucceeds() public {
        FeeToken t = new FeeToken();
        bytes32 id = _id(address(t), AMOUNT);
        t.mint(bond.depositAddress(id), AMOUNT); // vault holds AMOUNT, but vault -> bond loses 1%
        vm.expectRevert(KnockBond.ShortDeposit.selector);
        bond.open(owner, payer, address(t), AMOUNT, WINDOW, MSG, NONCE);
        bond.refundShort(owner, payer, address(t), AMOUNT, WINDOW, MSG, NONCE);
        // 1,000,000 -> 990,000 reaches the bond -> 980,100 reaches the payer
        assertEq(t.balanceOf(payer), 980_100);
        assertEq(t.balanceOf(address(bond)), 0);
        assertEq(t.balanceOf(bond.depositAddress(id)), 0);
    }

    function test_feeToken_underpaidDeposit_refundShortReturnsIt() public {
        FeeToken t = new FeeToken();
        bytes32 id = _id(address(t), AMOUNT);
        t.mint(bond.depositAddress(id), AMOUNT / 2);
        bond.refundShort(owner, payer, address(t), AMOUNT, WINDOW, MSG, NONCE);
        // 500,000 -> 495,000 reaches the bond -> 490,050 reaches the payer
        assertEq(t.balanceOf(payer), 490_050);
        assertEq(t.balanceOf(bond.depositAddress(id)), 0);
    }

    function test_refundShort_refundsAndAgainOnTopUp() public {
        bytes32 id = _id(address(usdc), AMOUNT);
        address dep = bond.depositAddress(id);
        usdc.mint(dep, 400);
        bond.refundShort(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE);
        assertEq(usdc.balanceOf(payer), 400);
        usdc.mint(dep, 100);
        bond.refundShort(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE);
        assertEq(usdc.balanceOf(payer), 500);
        assertEq(uint8(_state(id)), uint8(KnockBond.State.None));
        (uint64 r, uint64 j, uint64 e) = bond.recordOf(payer);
        assertEq(r + j + e, 0);
    }

    function test_refundShort_revertsWhenEmptyOrFull() public {
        vm.expectRevert(KnockBond.NotShort.selector);
        bond.refundShort(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE);
        usdc.mint(bond.depositAddress(_id(address(usdc), AMOUNT)), AMOUNT);
        vm.expectRevert(KnockBond.NotShort.selector);
        bond.refundShort(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE);
    }

    function test_refundShort_revertsOnHeldKnock() public {
        bytes32 id = _openDefault();
        usdc.mint(bond.depositAddress(id), 5);
        vm.expectRevert(KnockBond.BadState.selector);
        bond.refundShort(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE);
    }

    function test_open_afterRefundShortDeployedVault() public {
        bytes32 id = _id(address(usdc), AMOUNT);
        address dep = bond.depositAddress(id);
        usdc.mint(dep, 10);
        bond.refundShort(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE);
        assertGt(dep.code.length, 0);
        usdc.mint(dep, AMOUNT);
        bond.open(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE);
        assertEq(uint8(_state(id)), uint8(KnockBond.State.Held));
    }

    function test_rescue_returnsLateTokens_afterOpen() public {
        bytes32 id = _openDefault();
        usdc.mint(bond.depositAddress(id), 250);
        bond.rescue(id);
        assertEq(usdc.balanceOf(payer), 250);
        assertEq(usdc.balanceOf(address(bond)), AMOUNT); // held deposit untouched
    }

    function test_rescue_afterRefundShortThenOpen_returnsTopUp() public {
        bytes32 id = _id(address(usdc), AMOUNT);
        address dep = bond.depositAddress(id);
        usdc.mint(dep, 10);
        bond.refundShort(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE);
        usdc.mint(dep, AMOUNT);
        bond.open(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE);
        usdc.mint(dep, 33);
        bond.rescue(id);
        assertEq(usdc.balanceOf(payer), 10 + 33);
    }

    function test_rescue_revertsOnNoneKnock() public {
        bytes32 id = _id(address(usdc), AMOUNT);
        usdc.mint(bond.depositAddress(id), 5);
        vm.expectRevert(KnockBond.BadState.selector);
        bond.rescue(id);
    }

    function test_rescue_revertsWhenNothingLate() public {
        bytes32 id = _openDefault();
        vm.expectRevert(KnockBond.NothingToRescue.selector);
        bond.rescue(id);
    }
}
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd contracts && forge test --match-contract DepositsTest`
Expected: compile error, `Member "open" not found`.

- [ ] **Step 3: Write the implementation**

Add `recordOf` next to `termsOf`:
```solidity
    function recordOf(address payer) external view returns (uint64 replied, uint64 junked, uint64 expired) {
        Record memory r = _records[payer];
        return (r.replied, r.junked, r.expired);
    }
```

Add a new section before `// ---------- internal ----------`:
```solidity
    // ---------- deposits ----------

    function open(
        address owner,
        address payer,
        address token,
        uint256 amount,
        uint64 replyWindow,
        bytes32 messageHash,
        bytes32 nonce
    ) external nonReentrant returns (bytes32 knockId) {
        _checkParams(owner, payer, amount);
        knockId = knockIdOf(owner, payer, token, amount, replyWindow, messageHash, nonce);
        if (knocks[knockId].state != State.None) revert BadState();

        uint256 before = IERC20(token).balanceOf(address(this));
        _vault(knockId).sweep(IERC20(token), address(this));
        uint256 received = IERC20(token).balanceOf(address(this)) - before;
        if (received < amount) revert ShortDeposit();

        uint64 replyBy = uint64(block.timestamp) + replyWindow;
        knocks[knockId] = Knock(owner, payer, token, received, replyBy, State.Held);
        emit Opened(knockId, owner, payer, token, received, replyBy);
    }

    function refundShort(
        address owner,
        address payer,
        address token,
        uint256 amount,
        uint64 replyWindow,
        bytes32 messageHash,
        bytes32 nonce
    ) external nonReentrant {
        _checkParams(owner, payer, amount);
        bytes32 knockId = knockIdOf(owner, payer, token, amount, replyWindow, messageHash, nonce);
        if (knocks[knockId].state != State.None) revert BadState();

        // Measure what actually arrives, as open does, so a fee-on-transfer token
        // that would make open revert can still be refunded. A revert undoes the sweep.
        uint256 before = IERC20(token).balanceOf(address(this));
        _vault(knockId).sweep(IERC20(token), address(this));
        uint256 received = IERC20(token).balanceOf(address(this)) - before;
        if (received == 0 || received >= amount) revert NotShort();
        IERC20(token).safeTransfer(payer, received);
        emit RefundedShort(knockId, received);
    }

    function rescue(bytes32 knockId) external nonReentrant {
        Knock storage k = knocks[knockId];
        if (k.state == State.None) revert BadState();
        uint256 sent = _vault(knockId).sweep(IERC20(k.token), k.payer);
        if (sent == 0) revert NothingToRescue();
        emit Rescued(knockId, sent);
    }
```

Add inside `// ---------- internal ----------`:
```solidity
    function _checkParams(address owner, address payer, uint256 amount) internal pure {
        if (owner == address(0) || payer == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
    }
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd contracts && forge test --match-contract DepositsTest -vv`
Expected: 16 pass.

- [ ] **Step 5: Commit**

```bash
git add contracts
git commit -m "feat(contracts): open, refundShort and rescue"
```

---

### Task 5: Outcomes — `reply`, `replyBySig`, `junkBySig`, `expire` — and track records

**Files:**
- Modify: `contracts/src/KnockBond.sol`
- Test: `contracts/test/Outcomes.t.sol`

**Interfaces:**
- Produces: `reply(bytes32 knockId, bytes32 replyHash)`, `replyBySig(bytes32 knockId, bytes32 replyHash, bytes signature)`, `junkBySig(bytes32 knockId, bytes signature)`, `expire(bytes32 knockId)`, `recordOf(address) returns (uint64 replied, uint64 junked, uint64 expired)`.

- [ ] **Step 1: Write the failing tests**

`contracts/test/Outcomes.t.sol`:
```solidity
// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Base} from "./Base.t.sol";
import {KnockBond} from "../src/KnockBond.sol";
import {NoReturnToken} from "./mocks/Tokens.sol";

contract OutcomesTest is Base {
    bytes32 internal constant RH = keccak256("thanks");

    function _replySig(uint256 pk, bytes32 id) internal view returns (bytes memory) {
        return _sign(pk, keccak256(abi.encode(bond.REPLY_TYPEHASH(), id, RH)));
    }

    function _junkSig(uint256 pk, bytes32 id) internal view returns (bytes memory) {
        return _sign(pk, keccak256(abi.encode(bond.JUNK_TYPEHASH(), id)));
    }

    function _state(bytes32 id) internal view returns (KnockBond.State s) {
        (,,,,, s) = bond.knocks(id);
    }

    function _replyBy(bytes32 id) internal view returns (uint64 r) {
        (,,,, r,) = bond.knocks(id);
    }

    function test_reply_byOwner_refunds() public {
        bytes32 id = _openDefault();
        vm.prank(owner);
        bond.reply(id, RH);
        assertEq(usdc.balanceOf(payer), AMOUNT);
        assertEq(uint8(_state(id)), uint8(KnockBond.State.Refunded));
        (uint64 r,,) = bond.recordOf(payer);
        assertEq(r, 1);
    }

    function test_reply_byDelegate_refunds() public {
        vm.prank(owner);
        bond.setDelegate(delegateAddr);
        bytes32 id = _openDefault();
        vm.prank(delegateAddr);
        bond.reply(id, RH);
        assertEq(usdc.balanceOf(payer), AMOUNT);
    }

    function test_reply_byOthers_reverts() public {
        bytes32 id = _openDefault();
        vm.prank(stranger);
        vm.expectRevert(KnockBond.NotAuthorized.selector);
        bond.reply(id, RH);
    }

    function test_replyBySig_ownerOrDelegateOnly() public {
        vm.prank(owner);
        bond.setDelegate(delegateAddr);
        bytes32 id = _openDefault();
        vm.expectRevert(KnockBond.NotAuthorized.selector);
        bond.replyBySig(id, RH, _replySig(STRANGER_PK, id));
        vm.prank(stranger);
        bond.replyBySig(id, RH, _replySig(DELEGATE_PK, id));
        assertEq(usdc.balanceOf(payer), AMOUNT);
    }

    function test_replyBySig_byOwner() public {
        bytes32 id = _openDefault();
        bond.replyBySig(id, RH, _replySig(OWNER_PK, id));
        assertEq(uint8(_state(id)), uint8(KnockBond.State.Refunded));
    }

    function test_replyBySig_removedDelegateRejected() public {
        vm.prank(owner);
        bond.setDelegate(delegateAddr);
        bytes32 id = _openDefault();
        bytes memory sig = _replySig(DELEGATE_PK, id);
        vm.prank(owner);
        bond.setDelegate(address(0));
        vm.expectRevert(KnockBond.NotAuthorized.selector);
        bond.replyBySig(id, RH, sig);
    }

    function test_junkBySig_ownerOnly_paysOwner() public {
        vm.prank(owner);
        bond.setDelegate(delegateAddr);
        bytes32 id = _openDefault();
        vm.expectRevert(KnockBond.NotAuthorized.selector);
        bond.junkBySig(id, _junkSig(DELEGATE_PK, id));
        bond.junkBySig(id, _junkSig(OWNER_PK, id));
        assertEq(usdc.balanceOf(owner), AMOUNT);
        assertEq(uint8(_state(id)), uint8(KnockBond.State.Forfeited));
        (, uint64 j,) = bond.recordOf(payer);
        assertEq(j, 1);
    }

    function test_signatureForOtherKnockRejected() public {
        bytes32 id = _openDefault();
        bytes32 other = keccak256("other knock");
        bytes memory sig = _junkSig(OWNER_PK, other);
        vm.expectRevert(KnockBond.NotAuthorized.selector);
        bond.junkBySig(id, sig);
    }

    function test_signatureForOtherChainRejected() public {
        bytes32 id = _openDefault();
        bytes memory sig = _junkSig(OWNER_PK, id);
        vm.chainId(999);
        vm.expectRevert(KnockBond.NotAuthorized.selector);
        bond.junkBySig(id, sig);
    }

    function test_signatureForOtherContractRejected() public {
        KnockBond other = new KnockBond();
        bytes32 id = _openDefault();
        // a signature made for `other`'s domain
        bytes32 digest = other.hashTypedData(keccak256(abi.encode(bond.JUNK_TYPEHASH(), id)));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(OWNER_PK, digest);
        vm.expectRevert(KnockBond.NotAuthorized.selector);
        bond.junkBySig(id, abi.encodePacked(r, s, v));
    }

    function test_atReplyBy_replyAndJunkWork_expireReverts() public {
        bytes32 id = _openDefault();
        vm.warp(_replyBy(id));
        vm.expectRevert(KnockBond.TooEarly.selector);
        bond.expire(id);
        vm.prank(owner);
        bond.reply(id, RH);

        bytes32 nonce2 = bytes32(uint256(2));
        bytes32 id2 = bond.knockIdOf(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, nonce2);
        usdc.mint(bond.depositAddress(id2), AMOUNT);
        bond.open(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, nonce2);
        vm.warp(_replyBy(id2));
        bond.junkBySig(id2, _junkSig(OWNER_PK, id2));
        assertEq(uint8(_state(id2)), uint8(KnockBond.State.Forfeited));
    }

    function test_afterReplyBy_replyAndJunkRevert_expireRefunds() public {
        bytes32 id = _openDefault();
        vm.warp(_replyBy(id) + 1);
        vm.prank(owner);
        vm.expectRevert(KnockBond.WindowClosed.selector);
        bond.reply(id, RH);
        vm.expectRevert(KnockBond.WindowClosed.selector);
        bond.junkBySig(id, _junkSig(OWNER_PK, id));
        vm.prank(stranger);
        bond.expire(id);
        assertEq(usdc.balanceOf(payer), AMOUNT);
        (,, uint64 e) = bond.recordOf(payer);
        assertEq(e, 1);
    }

    function test_noOutcomeRunsTwice() public {
        bytes32 id = _openDefault();
        vm.prank(owner);
        bond.reply(id, RH);
        vm.prank(owner);
        vm.expectRevert(KnockBond.BadState.selector);
        bond.reply(id, RH);
        vm.expectRevert(KnockBond.BadState.selector);
        bond.replyBySig(id, RH, _replySig(OWNER_PK, id));
        vm.expectRevert(KnockBond.BadState.selector);
        bond.junkBySig(id, _junkSig(OWNER_PK, id));
        vm.warp(_replyBy(id) + 1);
        vm.expectRevert(KnockBond.BadState.selector);
        bond.expire(id);
    }

    function test_outcomesOnUnknownKnockRevert() public {
        bytes32 id = keccak256("nope");
        vm.expectRevert(KnockBond.BadState.selector);
        bond.reply(id, RH);
        vm.expectRevert(KnockBond.BadState.selector);
        bond.expire(id);
    }

    function test_noReturnToken_payoutsWork() public {
        NoReturnToken t = new NoReturnToken();
        bytes32 id = _id(address(t), AMOUNT);
        t.mint(bond.depositAddress(id), AMOUNT);
        bond.open(owner, payer, address(t), AMOUNT, WINDOW, MSG, NONCE);
        bond.junkBySig(id, _junkSig(OWNER_PK, id));
        assertEq(t.balanceOf(owner), AMOUNT);
    }

    function test_payoutUsesStoredAmount_notDonations() public {
        bytes32 id = _openDefault();
        usdc.mint(address(bond), 999); // donation straight to KnockBond
        vm.prank(owner);
        bond.reply(id, RH);
        assertEq(usdc.balanceOf(payer), AMOUNT);
        assertEq(usdc.balanceOf(address(bond)), 999);
    }

    function test_eachOutcomeRaisesTheRightCounter() public {
        // replied
        bytes32 a = _openDefault();
        vm.prank(owner);
        bond.reply(a, RH);
        // junked
        bytes32 n2 = bytes32(uint256(2));
        bytes32 b = bond.knockIdOf(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, n2);
        usdc.mint(bond.depositAddress(b), AMOUNT);
        bond.open(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, n2);
        bond.junkBySig(b, _junkSig(OWNER_PK, b));
        // expired
        bytes32 n3 = bytes32(uint256(3));
        bytes32 c = bond.knockIdOf(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, n3);
        usdc.mint(bond.depositAddress(c), AMOUNT);
        bond.open(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, n3);
        vm.warp(_replyBy(c) + 1);
        bond.expire(c);

        (uint64 r, uint64 j, uint64 e) = bond.recordOf(payer);
        assertEq(r, 1); assertEq(j, 1); assertEq(e, 1);
    }
}
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd contracts && forge test --match-contract OutcomesTest`
Expected: compile error, `Member "reply" not found`.

- [ ] **Step 3: Write the implementation**

Add a new section before `// ---------- internal ----------`:
```solidity
    // ---------- outcomes ----------

    function reply(bytes32 knockId, bytes32 replyHash) external nonReentrant {
        Knock storage k = _live(knockId);
        _requireReplier(k.owner, msg.sender);
        _refund(knockId, k, replyHash, msg.sender);
    }

    function replyBySig(bytes32 knockId, bytes32 replyHash, bytes calldata signature) external nonReentrant {
        Knock storage k = _live(knockId);
        bytes32 structHash = keccak256(abi.encode(REPLY_TYPEHASH, knockId, replyHash));
        address signer = ECDSA.recover(_hashTypedDataV4(structHash), signature);
        _requireReplier(k.owner, signer);
        _refund(knockId, k, replyHash, signer);
    }

    function junkBySig(bytes32 knockId, bytes calldata signature) external nonReentrant {
        Knock storage k = _live(knockId);
        bytes32 structHash = keccak256(abi.encode(JUNK_TYPEHASH, knockId));
        if (ECDSA.recover(_hashTypedDataV4(structHash), signature) != k.owner) revert NotAuthorized();
        k.state = State.Forfeited;
        _records[k.payer].junked++;
        IERC20(k.token).safeTransfer(k.owner, k.amount);
        emit Junked(knockId);
    }

    function expire(bytes32 knockId) external nonReentrant {
        Knock storage k = knocks[knockId];
        if (k.state != State.Held) revert BadState();
        if (block.timestamp <= k.replyBy) revert TooEarly();
        k.state = State.Refunded;
        _records[k.payer].expired++;
        IERC20(k.token).safeTransfer(k.payer, k.amount);
        emit Expired(knockId);
    }
```

Add inside `// ---------- internal ----------`:
```solidity
    function _live(bytes32 knockId) internal view returns (Knock storage k) {
        k = knocks[knockId];
        if (k.state != State.Held) revert BadState();
        if (block.timestamp > k.replyBy) revert WindowClosed();
    }

    function _requireReplier(address owner, address who) internal view {
        if (who == owner) return;
        address d = delegateOf[owner];
        if (d == address(0) || who != d) revert NotAuthorized();
    }

    function _refund(bytes32 knockId, Knock storage k, bytes32 replyHash, address by) internal {
        k.state = State.Refunded;
        _records[k.payer].replied++;
        IERC20(k.token).safeTransfer(k.payer, k.amount);
        emit Replied(knockId, replyHash, by);
    }
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd contracts && forge test --match-contract OutcomesTest -vv`
Expected: 17 pass.

- [ ] **Step 5: Run the whole suite**

Run: `cd contracts && forge test`
Expected: all tests in `AddressingTest`, `TermsTest`, `DepositsTest` and `OutcomesTest` pass.

- [ ] **Step 6: Commit**

```bash
git add contracts
git commit -m "feat(contracts): reply, replyBySig, junkBySig, expire and track records"
```

---

### Task 6: Balance invariant (fuzz)

**Files:**
- Test: `contracts/test/Invariant.t.sol`

**Interfaces:**
- Consumes: every `KnockBond` function from Tasks 2 to 5.

- [ ] **Step 1: Write the invariant test**

`contracts/test/Invariant.t.sol`:
```solidity
// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {KnockBond} from "../src/KnockBond.sol";
import {MockERC20} from "./mocks/Tokens.sol";

contract Handler is Test {
    KnockBond public bond;
    MockERC20 public usdc;
    address public owner = makeAddr("owner");
    address public payer = makeAddr("payer");

    bytes32[] public ids;
    uint256 public heldSum;
    uint256 public donated;
    uint256 private _nonce;

    constructor(KnockBond b, MockERC20 t) {
        bond = b;
        usdc = t;
    }

    function openKnock(uint256 amount, uint64 window, uint256 extra) external {
        amount = bound(amount, 1, 1e15);
        window = uint64(bound(window, 0, 30 days));
        extra = bound(extra, 0, 1e12);
        bytes32 nonce = bytes32(++_nonce);
        bytes32 id = bond.knockIdOf(owner, payer, address(usdc), amount, window, keccak256("m"), nonce);
        usdc.mint(bond.depositAddress(id), amount + extra);
        bond.open(owner, payer, address(usdc), amount, window, keccak256("m"), nonce);
        ids.push(id);
        heldSum += amount + extra;
    }

    function replyKnock(uint256 i) external {
        if (ids.length == 0) return;
        bytes32 id = ids[i % ids.length];
        (,,, uint256 amt, uint64 replyBy, KnockBond.State s) = bond.knocks(id);
        if (s != KnockBond.State.Held || block.timestamp > replyBy) return;
        vm.prank(owner);
        bond.reply(id, bytes32(0));
        heldSum -= amt;
    }

    function expireKnock(uint256 i) external {
        if (ids.length == 0) return;
        bytes32 id = ids[i % ids.length];
        (,,, uint256 amt, uint64 replyBy, KnockBond.State s) = bond.knocks(id);
        if (s != KnockBond.State.Held) return;
        if (block.timestamp <= replyBy) vm.warp(uint256(replyBy) + 1);
        bond.expire(id);
        heldSum -= amt;
    }

    function donate(uint256 v) external {
        v = bound(v, 0, 1e12);
        usdc.mint(address(bond), v);
        donated += v;
    }
}

contract InvariantTest is Test {
    KnockBond internal bond;
    MockERC20 internal usdc;
    Handler internal handler;

    function setUp() public {
        bond = new KnockBond();
        usdc = new MockERC20("USD Coin", "USDC", 6);
        handler = new Handler(bond, usdc);
        targetContract(address(handler));
    }

    function invariant_balanceEqualsHeldPlusDonations() public view {
        assertEq(usdc.balanceOf(address(bond)), handler.heldSum() + handler.donated());
    }

    function invariant_balanceAtLeastHeld() public view {
        assertGe(usdc.balanceOf(address(bond)), handler.heldSum());
    }
}
```

- [ ] **Step 2: Run it**

Run: `cd contracts && forge test --match-contract InvariantTest -vv`
Expected: 2 invariants pass across 128 runs. If either fails, the bug is in `KnockBond`, not the handler: read the counterexample sequence and fix the contract.

- [ ] **Step 3: Commit**

```bash
git add contracts/test/Invariant.t.sol
git commit -m "test(contracts): balance invariant over open, reply, expire and donations"
```

---

### Task 7: Deploy to HSK testnet 133 and copy the ABI to `shared/`

**Prerequisites:** The deployer wallet holds testnet HSK on chain 133. The user funds it after Step 1 (the faucet is the user's to find; the agent has not verified a faucet URL).

**Files:**
- Create: `contracts/script/Deploy.s.sol`
- Create: `scripts/copy-abi.sh`
- Create: `shared/abi/KnockBond.json`, `shared/deployments.json`
- Create: `.env.example`

**Interfaces:**
- Produces: `shared/abi/KnockBond.json` (the ABI array) and `shared/deployments.json` (`{"133": {"KnockBond": "0x…", "commit": "<sha>"}}`), which Plans 2 to 4 import.

- [ ] **Step 1: Create the deployer and relayer wallets**

Run: `cast wallet new` twice. Put the results in the root `.env` (git-ignored; check with `git check-ignore .env`, which must print `.env`):
```
DEPLOYER_PRIVATE_KEY=0x…
RELAYER_PRIVATE_KEY=0x…
HSK_TESTNET_RPC=https://testnet.hsk.xyz
```

`.env.example` (committed, no values):
```
DEPLOYER_PRIVATE_KEY=
RELAYER_PRIVATE_KEY=
HSK_TESTNET_RPC=https://testnet.hsk.xyz
```

Give the user the two **addresses** (never the keys) to fund with testnet HSK.

- [ ] **Step 2: Check the chain and the balance**

Run: `cast chain-id --rpc-url https://testnet.hsk.xyz`
Expected: `133`. If not, stop and report.

Run: `cast balance <deployer address> --rpc-url https://testnet.hsk.xyz --ether`
Expected: more than 0. If 0, wait for the user's funding.

- [ ] **Step 3: Write the deploy script**

`contracts/script/Deploy.s.sol`:
```solidity
// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {KnockBond} from "../src/KnockBond.sol";

contract Deploy is Script {
    function run() external returns (KnockBond bond) {
        vm.startBroadcast(vm.envUint("DEPLOYER_PRIVATE_KEY"));
        bond = new KnockBond();
        vm.stopBroadcast();
        console.log("KnockBond", address(bond));
    }
}
```

- [ ] **Step 4: Dry-run, then deploy**

Run (dry run): `cd contracts && set -a && source ../.env && set +a && forge script script/Deploy.s.sol --rpc-url $HSK_TESTNET_RPC`
Expected: simulation succeeds and prints a `KnockBond` address.

Run (deploy): `forge script script/Deploy.s.sol --rpc-url $HSK_TESTNET_RPC --broadcast`
Expected: `ONCHAIN EXECUTION COMPLETE & SUCCESSFUL` and a `KnockBond` address.

Run: `cast code <address> --rpc-url $HSK_TESTNET_RPC | head -c 20`
Expected: starts with `0x6080`, not `0x`.

- [ ] **Step 5: Smoke-test the deployment on-chain**

Run: `cast call <address> "knockIdOf(address,address,address,uint256,uint64,bytes32,bytes32)(bytes32)" 0x0000000000000000000000000000000000000001 0x0000000000000000000000000000000000000002 0x0000000000000000000000000000000000000003 1000000 300 0x$(printf '%064d' 0) 0x$(printf '%064d' 1) --rpc-url $HSK_TESTNET_RPC`
Expected: a 32-byte hash. Then `cast call <address> "depositAddress(bytes32)(address)" <that hash> --rpc-url $HSK_TESTNET_RPC` returns an address.

- [ ] **Step 6: Copy the ABI and record the deployment**

`scripts/copy-abi.sh`:
```bash
#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p shared/abi
jq '.abi' contracts/out/KnockBond.sol/KnockBond.json > shared/abi/KnockBond.json
echo "wrote shared/abi/KnockBond.json"
```

Run: `chmod +x scripts/copy-abi.sh && ./scripts/copy-abi.sh`

`shared/deployments.json` (fill in the real address and the commit hash from `git rev-parse HEAD`):
```json
{
  "133": { "KnockBond": "0x<address from Step 4>", "commit": "<git rev-parse HEAD>" }
}
```

- [ ] **Step 7: Commit**

```bash
git add contracts/script scripts shared .env.example
git commit -m "feat(contracts): deploy KnockBond to HSK testnet 133; ABI in shared/"
```

The `contracts/broadcast/` folder for the real run is committed with it (it holds no keys; dry runs are git-ignored).
