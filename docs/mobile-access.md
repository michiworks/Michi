# Phone access with Tailscale

Open Settings → Machines → Phone access to use this machine's Michi from your
phone. You can also select a saved remote machine. Chats, agents and files
continue to live on the selected machine.

1. Install [Tailscale](https://tailscale.com/download) on the machine running
   Michi. Michi detects its CLI, including the macOS app. Use **Open Tailscale**
   when the app needs to start. Approve the operating system's VPN permissions.
2. Choose **Connect Tailscale**, then **Continue Tailscale sign-in**. Sign in
   in your browser. Your tailnet administrator may need to approve the device.
3. Turn on **Phone access**. If requested, choose **Allow Tailscale
   HTTPS** and finish Tailscale's consent page. Michi checks its Serve mapping
   and authenticated HTTPS ingress before displaying the phone link and QR.
4. Install Tailscale on your phone, sign in with the same account, and connect
   its VPN. Scan the QR with your phone camera. The link stays reusable while
   phone access is enabled. For a macOS host, scan again after restarting Michi
   or turning phone access off and on.
5. Keep this computer awake with Michi running. On iPhone, Tailscale's VPN On
   Demand can reconnect automatically. Another active VPN may interrupt it.

Michi uses private **Tailscale Serve**. It does not enable public Funnel.
Only the Tailscale login that owns the host can access this ingress; tagged
hosts are unsupported. On Linux, a separate Unix socket in an owner-only
directory receives verified identity headers. HTTP and WebSocket
requests retain origin checks, and the backend bearer token stays on the server.
Phone requests cannot enable phone access or publish another machine through a
saved connection.

On macOS, Michi uses a paired loopback TCP listener so Tailscale Standalone
can forward requests without Unix socket access or administrator privileges.
Scan the QR with the phone's Camera app to open the web version. The per-run
key is carried in a URL fragment, exchanged for a Secure, HttpOnly,
SameSite=Strict cookie, then removed from browser history. HTTP and WebSocket
requests require both pairing and the owner's Tailscale identity; forging a
local identity header alone cannot grant access. Restarting Michi or turning
phone access off and on revokes the link and sessions; scan the new QR.
These paired links currently use the browser, not the native iOS scanner.
Linux and Windows retain their existing root links and native-client flow.

`npm run test:phone-pairing` verifies browser pairing and revocation with a
local HTTPS stand-in for Serve. It requires OpenSSL and Playwright Chromium;
it neither installs nor invokes Tailscale. Actual Standalone/phone connectivity
still requires testing on a machine with Tailscale installed.

Windows Tailscale Serve cannot target a Unix socket, so Michi listens on a
separate loopback TCP port. Any local process can connect to such a port, and
Tailscale can also dial loopback for tailnet peers. Michi therefore reads no
request bytes until Windows proves that the connection belongs to the running
`Tailscale` service, or its `tailscaled.exe` child, installed beside the CLI.
Michi checks the exact connection in the TCP table, the service registration,
the parent process and process creation times. Every request must also start
with a random path segment that only Michi's own Serve mapping adds. If any
check fails or Windows does not provide the needed information, Michi refuses
the connection; it never falls back to trusting the header. The phone link
contains only the HTTPS hostname. Another Serve entry that can reach Michi's
ingress stops phone access on every platform. That includes a raw TCP forward,
any loopback spelling, a DNS name on Michi's port, and a Unix socket alias.

Windows isolation between mutually untrusted users on a shared computer is not
yet verified. A local user who can both read the Serve target and make Tailscale
deliver raw traffic to that target could undermine the path-secret boundary.
The configuration audit runs on status polls and cannot exclude a route added
and removed between polls. Do not rely on this implementation for shared-host
isolation until that case has been validated on Windows.

Michi preserves other Serve and Funnel listeners. It chooses a free HTTPS port,
starting with 443, 8443 and 9443. **Turn off** closes Michi's streams and its own
foreground Serve process. It does not reset Serve or disconnect Tailscale.
If another service later claims the port, enabling again may change the URL.

The explicit enabled preference is stored in `<data-dir>/mobile-access.json`
and restored after a restart. A preference without a matching provider stays
off. Losing a verifiable identity or Serve mapping removes the displayed URL
and closes active streams. Changing accounts or making the listener public
stops access and requires enabling it again.

Hosting requires a personal backend with its built Web UI on macOS, Linux or
Windows. Windows hosting needs the official per-machine Tailscale installation
and the built-in Windows PowerShell. Michi does not require administrator rights,
change firewall rules or modify Tailscale's service. Windows hosting has
automated tests with simulated Windows data only. It still needs acceptance on a
real Windows machine. Cloud or session-authenticated deployments cannot host
phone access. Phones can use iOS or Android. Native desktop browser tabs and file
dialogs remain desktop features.

Use `MICHI_TAILSCALE_BIN` to select another installed CLI. On Windows it must
be an absolute local `.exe` path. Without it, Michi uses only
`Program Files\Tailscale\tailscale.exe` and never searches `PATH`. An exported
`MICHI_MOBILE_ACCESS=1` explicitly starts this build's provider on boot. Production
Web UI requests use `/api` on the phone page's own origin; avoid a localhost-only
`VITE_API_URL` when building for phone access.

Automated tests cover setup states, consent, retries, account changes, HTTPS
reachability, owner and origin checks, SSE and WebSocket transport, and the
browser's desktop and narrow-screen setup flow. These checks use CLI fixtures
and mock APIs; a physical-phone connection requires separate acceptance.

References: [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve),
[iPhone VPN On Demand](https://tailscale.com/docs/features/client/ios-vpn-on-demand),
[Serve target rules](https://github.com/tailscale/tailscale/blob/main/ipn/serve.go),
[Serve identity headers](https://github.com/tailscale/tailscale/blob/main/ipn/ipnlocal/serve.go),
[Windows service process](https://github.com/tailscale/tailscale/blob/main/cmd/tailscaled/tailscaled_windows.go).

## Phone text size

In the phone layout, **Settings → Appearance → Text size** chooses **Small**
(15 px messages, the default), **Medium** (16 px) or **Large** (18 px); Medium
and Large also step up the rest of the phone's interface. It takes the place
of the desktop's text size, density and composer size settings on the phone and
does not change them. The choice is saved with the machine's settings, so
phones that open the same machine share it.

## Phone terminals

Phones, browsers and the desktop's remote workspaces use terminals that the
backend runs (`backend/src/services/terminalHost.ts`); Electron's local
workspaces keep their own PTY, which a phone cannot see. Several windows can
show one backend shell, so a terminal that a desktop remote workspace or a
browser opened on a machine appears under **Running terminals** in New pane
on a phone that opens the same machine. The window that typed last sets the
terminal's size. Output is numbered; a phone that reconnects after sleep or a
network change receives only what it missed, and input whose delivery is
uncertain is dropped rather than sent twice. Closing a pane ends the shell only when no other window shows
it; a terminal no window has opened for 24 hours is closed.

A shell runs any command as the backend's user, so phones get terminals only
after **Settings → Machines → Phone access → Terminal** is turned on, on the
computer, for the machine chosen in the phone access machine menu. It is off
by default, asks for confirmation before turning on, and turning it off
disconnects the phones while the shells keep running. The setting is stored
per machine in `phone-terminal.json` in the data directory; a machine whose
build has no backend terminals shows no Terminal row. The phone gateway
refuses every `/mobile-access` path, so a phone cannot change it. While it is
off, a phone's New pane shows Terminal as off and says why. Requests through
the gateway carry `x-michi-via: phone`, which may only
remove access: the gateway always sets it, and the desktop proxy keeps it when
it forwards a phone's request to a remote machine, whose own setting then
applies. Signed-in and multi-user backends (`MICHI_REQUIRE_AUTH`,
`MICHI_CLOUD`) run no terminals. Shells do not inherit the backend's
`MICHI_*` tokens and keys.

Terminals need node-pty, an optional dependency. macOS and Windows use its
prebuilt binary; Linux compiles it during `npm install`, and
`remote:launch` points node-gyp at Python 3.8 or newer when the default
`python3` is older. Where it cannot be built, terminals report that they are
unavailable and everything else installs as before; `npm rebuild node-pty`
in the Michi folder retries the build.

On a phone, a row above the keyboard adds esc, tab, ctrl, the arrow keys and
`~ / | -`. Ctrl applies to the next key. The keys never take focus from the
terminal, so the keyboard stays open.

#### Terminals on a phone

Turn on **Terminal on phone** on the host machine and confirm the prompt to allow shell sessions through the paired phone. Turn it off to remove terminal access while keeping chat available.
