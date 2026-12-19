---
title: "WSL as Attack Surface: The State of the Art in 2026 (and Why Your EDR Is Looking the Other Way)"
date: 2026-12-19
description: "State of the art of WSL as attack surface: Windows→WSL execution, the network blind spot, distro data, interop, persistence, escalation and public cases. Mechanisms, artifacts and detection."
image: /images/blog/wsl2_evasion.png
tags: ["red-team", "wsl2", "offensive-security", "hardening", "windows"]
featured: true
---

***TL;DR –*** *WSL2 is not "a Linux inside Windows" in the decorative sense. It's a real Linux VM, with its own kernel, its own network and its own disk, living on every dev workstation you know, and in most companies nobody monitors it as what it is. This post is the state of the art of that surface at the end of 2026: which techniques are known, what artifacts they leave, what a defender can see if they know where to look, and what's changing with Microsoft's recent hardening. Spoiler: almost everything interesting here isn't a bug. It's the product working as designed.*

## Intro

I use WSL every day. As far as I'm concerned, Windows is basically an expensive Linux terminal launcher with Office glued on. And like I wrote in my [AF_VSOCK post](https://maindavis.com/en/blog/wsl2_redteam_evasion/), that lightweight Hyper-V VM is a very comfortable place to work from... and, through security glasses, a very uncomfortable place to defend.

The question I ask myself every time I land on a developer machine isn't whether it has WSL. It's whether anyone at that company has thought about WSL as what it is: a second operating system, with its own credentials, its own network, and bridges running both ways to the host. Usually the answer is no. The EDR watches Windows. The SOC has rules for Windows. And inside the VM there's a whole Ubuntu living its life.

This isn't a patch-notes reading, although WSL 3.1.0 (pre-release from December 11, stable is still 3.0.5) will show up where it changes the picture. It's a tour of the whole surface, technique by technique, with what's publicly known as of December 2026. Where something comes from third-party analysis and I haven't verified it in the code, I'll say so. Where I haven't tried something on an engagement, same.

## Why WSL Is a Surface and Not a Curiosity

WSL1, the 2016 one, was a translation layer: Linux syscalls went through the Windows kernel. WSL2, since 2019, is a different story: a lightweight utility VM on Hyper-V running a Microsoft-maintained Linux kernel, with distros living inside it as isolated environments on that VM. In 2025 Microsoft open-sourced the code. Some drivers and libraries are still proprietary, but today most of the plumbing can be read.

That architecture leaves four properties that, together, are the problem:

- **An enclave with no sensor.** Linux processes run inside the VM. The host EDR sees, at most, the plumbing: `wsl.exe`, `wslhost.exe`, `wslservice.exe`. What happens inside —which binaries, which connections, which files— doesn't show up in Windows telemetry unless the product has specific WSL integration, which is not the norm.
- **Bridges in both directions.** Interop lets Linux launch Windows binaries. Automount mounts the Windows disk at `/mnt/c` read-write. And from Windows, the distro filesystem is served over `\\wsl.localhost\`. The boundary is porous by design, because if it weren't, nobody would use WSL to get work done.
- **Its own network.** The network stack lives inside the VM. In NAT mode it egresses through a virtual adapter; in mirrored mode it shares interfaces with the host. In neither case does Sysmon see connections with a Windows process behind them, because there isn't one.
- **The dev's loot.** The distro accumulates whatever the developer needs to work: SSH keys, cloud tokens, dotfiles, shell histories, scripts that talk to production. All in an `ext4.vhdx` that's unencrypted by default.

*A forensics talk this year summed it up with a line I love for how depressing it is: there is no such thing as "WSL forensics". No ETW providers of its own, no text logs, no activity database. Just indirect traces in the registry and the vhdx. We'll come back to that.*

With that map in hand, technique by technique.

## 1. Executing Inside the Distro from Windows: Three Roads, Three Noise Levels

The obvious way across from Windows to the distro is `wsl.exe`. It works, it's legitimate, it's signed by Microsoft... and it leaves a child process with a command line that, if an analyst looks at it, tells the whole story. As an artifact it's perfect: parent, child, command, timestamp. All in Sysmon Event ID 1.

The second road is the one everyone assumes is the elegant one: the official `WslLaunch` API exposed by `WslApi.dll`. SpecterOps decompiled it in their [January 2026 post](https://specterops.io/blog/2026/01/16/one-wsl-bof-to-rule-them-all/) and found what is now a classic: `WslLaunch` formats a command string and launches `wsl.exe` via `CreateProcess`. In other words, the official API does exactly what you'd do by hand, with exactly the same artifacts. *Thanks, Microsoft. Very reassuring to know the "supported" path and the "suspicious" path are the same path.*

The third road is the genuinely interesting one: the COM interface backing the WSL service, documented in `wslservice.idl` in the open repo. That interface exposes low-level functions, including `CreateLxProcess`, which creates Linux processes inside a distro without going through a `wsl.exe` child. No new process on the host, no screaming command line. For a defender the difference is huge: the easiest artifact to hunt disappears.

The price, and it's a serious one, is that interface's instability. Microsoft has changed the COM interface between versions while reusing the same CLSID: arguments appear and disappear, functions move around the vtable. A client compiled against the current IDL can crash —or call the wrong function entirely— on an older install. SpecterOps solved it by extracting the marshalling metadata from `WslServiceProxyStub.dll` in every published MSI, reconstructing the IDLs per version, and picking the right interface based on the installed version, which can be read from the registry at `HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Lxss\MSI`. Eight distinct interfaces and counting.

What does that mean for detection? Rules based on "weird process spawning wsl.exe" catch the noisy road and nothing else. The COM road needs telemetry on COM activation and service calls, which almost nobody collects. And mind the opposite nuance: since `WslLaunch` legitimately spawns `wsl.exe`, there's benign software doing exactly the pattern your rule flags as suspicious. Noise in both directions. *Lovely.*

Inventory commands that do belong in your defensive playbook:

```powershell
wsl --list --verbose
reg query HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Lxss\MSI
```

The first tells you which distros exist and whether they're running. The second, which WSL version is installed — which is exactly the data point that decides which COM interface exists on that machine.

## 2. Inside the Distro: The Network Blind Spot

Once inside, Linux activity is, to the host, background noise from a VM. The case I already dissected in the [AF_VSOCK post](https://maindavis.com/en/blog/wsl2_redteam_evasion/) is the extreme: vsock traffic travels memory-to-memory over VMBus, never touching NDIS or WFP, so there's no Windows network event that describes it.

But you don't need vsock to be blind. The distro's regular networking is already a correlation problem:

In **NAT mode** (the classic one), the distro has its own virtual subnet and egresses through the host. A network sensor sees traffic leaving the workstation's IP. An EDR on the host sees... the virtual adapter moving packets, with no Windows process to attribute them to. If your detection depends on "process X connected to destination Y", inside WSL there is no process X. There's a VM.

In **mirrored mode**, the distro shares the host's interfaces and `localhost` means the same thing on both sides. That improves the dev experience and makes attribution even worse: distro listeners look like host listeners, and telling which side opened a connection becomes an act of faith. Microsoft has been polishing this mode —3.1.0 carries DNS, NAT, firewall-policy and mirrored-stability fixes— but polishing connectivity is not the same as providing visibility.

Azersky's talk at Moscow Forensics Day 2026 puts it without anesthesia: the WSL2 network stack is isolated inside the VM and Sysmon or the host EDR do not see the connections. Not "see them poorly". They're not in their world.

What can a defender do? Watch the network from outside the endpoint (proxy, DNS, NetFlow) and accept that process attribution is gone; or put telemetry inside the distro, which almost no company does because the distro is considered "the dev's". That second sentence is, in my experience, the real hole: not technical, organizational.

## 3. Distro Data, Reachable from Windows Without Even Entering

This is the least glamorous technique and, on developer machines, probably the most profitable of all. You don't need to execute anything inside the distro to read its contents. From the user's Windows session there are two roads:

The first is the `\\wsl.localhost\<distro>\` share, served by the Plan 9 (9p) server running in the guest. File Explorer opens it like any other folder. The second is the disk itself: an `ext4.vhdx` in the distro package's `LocalState` folder, readable with the Windows user's permissions and unencrypted by default.

What usually lives in there, you already know: SSH keys (often without a passphrase, because "it's just for work"), cloud credentials in `~/.aws` or equivalent, tokens in dotfiles and environment variables, `.bash_history` with commands against real systems, repos with secrets in git history. SpecterOps says it plainly in their post: on the dev machines they land on during red teams, the distro comes with unprotected keys and credentials in dotfiles as standard equipment.

For detection, the problem is that reading files from your own distro from your own session is indistinguishable from working. No event screams. The real mitigation isn't a rule: it's hygiene. Passphrases on keys, short-lived credentials, secrets out of dotfiles, and assuming that whoever holds the Windows session also holds the entire distro. Because they do. See the escalation section for the punchline.

And one architecture detail that connects to the recent hardening: that Plan 9 server serving the filesystem to the host listens on a vsock channel. In WSL 3.1.0, PR [#42227](https://github.com/microsoft/WSL/pull/42227) makes it refuse connections that don't originate from the host, with neighboring patches validating UIDs in the 9p `Tattach` and permissions when opening directories. Translation: until very recently, a process inside the guest could present itself to that server as if it were the host. Microsoft has closed that. The fact that they closed it now tells you the 9p boundary has been under audit, and that it was more porous than the design suggests.

## 4. Reverse Interop: The ELF That Talks to Windows

In the other direction, a Linux process can launch Windows binaries directly: type an `.exe` name in the distro and Windows runs it, thanks to the interop mechanism built on `binfmt_misc`. To the host EDR, that Windows process's parent is the WSL plumbing —in practice, activity attributed to system processes like `dllhost.exe`— not the Linux binary that originated it. The process chain an analyst reconstructs has a link that basically says "WSL did a thing".

Add automount: `/mnt/c` exposes the Windows disk read-write from the distro. A compromised distro can touch host files, and a host process can touch distro files. The two systems share a filesystem in practice, however separate they are on paper.

Turning both off is possible and documented by Microsoft in the WSL configuration: two settings in `/etc/wsl.conf` disable interop and automount. Almost nobody does it, because turning it off breaks the workflow that justifies WSL in the first place. That's the underlying tension of this whole post: every bridge that makes WSL useful is a bridge that makes the boundary irrelevant. There's no patch for that. There are configuration decisions almost no company makes.

For a defender, the useful signal here is the Windows process whose ancestor is the WSL plumbing and which does things a dev wouldn't do from a Linux terminal. Elastic, for instance, maintains public rules for execution via WSL and for host filesystem changes originating in WSL. They exist. The question is whether your SOC has them enabled and tuned, or whether they're sitting in the "rules that came by default and nobody looked at" folder.

## 5. Distro-Associated Persistence: The Lxss Registry Doesn't Lie

WSL lets you import a distro from a tarball with `wsl --import`. That's a legitimate feature for carrying your environment from place to place. It also means an entire distro —with whatever contents— can be registered on a machine without looking like software installation: no installer, no new service, no attention-grabbing entry in "Programs and Features". It sits dormant until something starts it.

But it leaves a trace, and a very concrete one: the registry. Every distro registers under `HKCU\Software\Microsoft\Windows\CurrentVersion\Lxss\`, with values like `DistributionName`, `BasePath` and `PackageFamilyName`. Elastic has a public rule, "Windows Subsystem for Linux Distribution Installed", that watches exactly for changes to `PackageFamilyName` under that key, because a new distro appearing on a machine is an event that deserves a look. It's one of the few WSL detections that are cheap, precise and low in false positives if your distro fleet is homologated.

Basic defensive inventory:

```powershell
reg query HKCU\Software\Microsoft\Windows\CurrentVersion\Lxss /s
```

That lists the distros registered for the user, where each vhdx lives and under what name. If a distro shows up that your team doesn't recognize, you have a pending conversation with that machine.

Persistence "from inside" —what the distro does when it boots, via its init, systemd if enabled, or shell files— lives inside the vhdx, where the host EDR doesn't look. And persistence "from outside" that relaunches the distro periodically leaves classic Windows artifacts (scheduled tasks, Run keys) pointing at `wsl.exe`, which are huntable with bread-and-butter rules. The weak point remains the same: what happens inside the vhdx is sensorless territory.

## 6. Escalation: Root in the Distro Is Not a Boundary, and the CVEs Don't Help

Start with what isn't a bug: from the user's Windows session, entering the distro as root asks for no password. That's WSL's documented behavior, designed so the dev can administer their environment. The security consequence is that Unix permissions inside the distro protect nothing against whoever already holds the Windows session. The distro is not a compartment. It's a folder with a kernel inside.

From there, "real" escalation —from the distro or the user to the host— has historically come down two roads: bugs in the plumbing that crosses the boundary, and bugs in the Linux kernel running in the VM.

For the plumbing, WSL 3.1.0 is a good snapshot of where the surface was: a `wsl --debug-shell` named pipe whose name was predictably derived from the SID (PR [#42397](https://github.com/microsoft/WSL/pull/42397) moves it to a random name), the Plan 9 server accepting connections from the wrong side, use-after-frees in the DNS resolver, the registry watcher and environment-variable helpers, registry operations without impersonation, and a `RegisterDeviceHost` that didn't check the PID matched the caller. Every channel crossing the boundary —DNS, registry, environment, 9p, COM— is code processing data from the other side. That code has had memory bugs until yesterday, literally.

And then there's the service. `wslservice.exe` is a Microsoft-signed process orchestrating the whole contraption on the host. In 3.1.0, PR [#41891](https://github.com/microsoft/WSL/pull/41891) enables Arbitrary Code Guard at the service level, so the process is born with W^X and there's no injection window during startup. The nuance, per third-party analysis of the installer that I haven't verified in the diff: activation would be gated on Windows builds 27841 or higher, above current Windows 11 24H2/25H2 builds. If that's right, on today's real fleet the patch exists in the changelog and doesn't protect yet. *Aspirational hardening, my favorite genre.*

For the kernel, the recent example everyone cites is Copy Fail (CVE-2026-31431), a Linux kernel LPE in the `AF_ALG`/`algif_aead` path that was shown exploitable unmodified on WSL2 with Microsoft's kernel of the time, and which made CISA's KEV catalog. The lesson isn't the specific CVE, which is patched by now: it's that the distro runs third-party code all day —`npm install`, `pip install`, build scripts— and a kernel LPE turns "code as user in the distro" into "root in the distro", with `/mnt/c` and interop waiting on the other side. Root in WSL is not Windows administrator. But with the bridges open, the distance is shorter than anyone would like.

The cadence of local-escalation CVEs in WSL isn't reassuring either: October 2026's Patch Tuesday alone had three (heap overflow, use-after-free and a TOCTOU race, all 7.8), and December added another use-after-free with escalation to SYSTEM (CVE-2026-105730). It's not that WSL is especially fragile; it's that it's a lot of privileged code parsing input from an environment the user controls. That combination always produces CVEs. The defense is boring and effective: WSL updated, Windows updated, and not treating the distro as a trust zone.

## 7. Public Cases: This Isn't Theory Anymore

For years, WSL abuse was red-team-blog and conference-talk material. Not anymore.

Azersky's talk collects two recent cases. The first, from early February 2026: Qilin affiliates got in via RDP or an already-present RAT, enabled or deployed WSL on the machine, and ran the ransomware in ELF format inside the Linux environment. Since the Windows filesystem is mounted in the distro, the ELF encrypted user files on NTFS from inside the VM. The encryption, seen from Windows, was not done by a Windows process. *That sentence should be framed in more than one SOC.*

The second, from August 2026: a stealer distributed via npm typosquatting, with package names differing by character transposition. The malicious code lands where all npm code lands on a dev machine: in the distro, as the user, with access to everything the distro stores and to the bridges toward the host.

Notice the pattern in both cases: nobody exploited a WSL 0-day. They used WSL as what it is —a functional Linux environment inside Windows— because that already gave them evasion of PE-oriented sensors, access to the host filesystem, and a network the EDR can't correlate. The technique is the product.

*And a note on intellectual hygiene that the talk itself makes and I endorse: lists of "groups that use WSL" circulate with famous names that no source supports. If your threat report cites three APTs using WSL and you can't link a single case, your report is literature.*

## The Table I Wish I'd Had

| Technique | Main artifact | Detection today |
|---|---|---|
| Execution via `wsl.exe` / `WslLaunch` | Child process with command line (Sysmon 1) | Process rules; noise from legitimate use |
| Execution via COM `CreateLxProcess` | COM activation against the service; no `wsl.exe` child | Almost nobody collects that telemetry |
| Activity and network inside the distro | Traffic with no associated Windows process | External network only (proxy/DNS/NetFlow) or a sensor in the distro |
| Reading data via `\\wsl.localhost` / vhdx | File access under the user's session | Indistinguishable from normal work; secret hygiene |
| Interop ELF → Windows binaries | Windows process with WSL plumbing as ancestor | Elastic-style execution-via-WSL rules |
| Distro import | `Lxss\*\PackageFamilyName` registry, new vhdx | Elastic's public rule; cheap and precise |
| Persistence inside the vhdx | Nothing visible from the host | No sensor in the distro, invisible |
| Escalation via plumbing/kernel bugs | `wslservice`/`wslhost` crashes, CVEs | Patching; the CVE cadence is constant |

## What a Defender Should Monitor (and Where This Is Going)

If I had to keep only the actionable part, it'd be this. Inventory: know which machines have WSL, which distros and which version, because without that everything else is decoration. Registry: alert on new distros via the Lxss key, which is the best signal-to-noise detection in this whole topic. Processes: rules for `wsl.exe` spawned by weird parents and for Windows processes whose ancestor is the WSL plumbing, accepting there will be legitimate noise to tune. Configuration: decide consciously whether interop and automount are on in your fleet, instead of finding out during an incident. And secrets: assume the distro is readable by whoever holds the session, and treat the credentials living there accordingly.

And Microsoft? The direction is clear and, honestly, the right one: audit the host/guest boundary and close the channels that shouldn't be open —Plan 9 host-only, unpredictable pipes, ACG on the service, identity validation on COM calls—. Every release will plug another corner of the plumbing. What won't disappear is the center: interop, automount, its own network and an unencrypted disk are the features that sell WSL. The day that changes by default, this post becomes obsolete and I'll be delighted to write the next one.

Until then, my operator summary is the usual one: if I land on a developer machine with WSL, I know where I'm spending the afternoon. And if I defend one, I know where I should be looking.

*Future work, in case anyone feels like it: the COM interface also exposes installing distros, so in theory you could bring a distro to hosts that don't even have one. SpecterOps flagged it in January. As far as I know, nobody has published it yet.*

## References

- [One WSL BOF to Rule Them All – SpecterOps](https://specterops.io/blog/2026/01/16/one-wsl-bof-to-rule-them-all/) — `WslLaunch`, COM `CreateLxProcess` and the version chaos.
- [Official WSL 3.1.0 release notes](https://github.com/microsoft/WSL/releases/tag/3.1.0) — hardening PRs cited.
- [#42397 – Use a random name for the debug shell named pipe to prevent hijacking](https://github.com/microsoft/WSL/pull/42397)
- [#42227 – Refuse plan9 connections that don't originate from the host](https://github.com/microsoft/WSL/pull/42227)
- [#41891 – Enable Arbitrary Code Guard at the service level](https://github.com/microsoft/WSL/pull/41891)
- [DFIR vs WSL – Vladislav Azersky, Moscow Forensics Day 2026](https://2026.moscow-forensics-day.workers.dev/en/summary/09-azersky) — artifacts, Qilin and npm cases.
- [Windows Subsystem for Linux Distribution Installed – Elastic](https://www.elastic.co/docs/reference/security/prebuilt-rules/rules/windows/defense_evasion_wsl_registry_modification) — rule over the Lxss key.
- [Advanced WSL configuration – Microsoft Learn](https://learn.microsoft.com/en-us/windows/wsl/wsl-config) — interop, automount and network modes.
- [Red Team with WSL2: Network Monitoring Blind Spot](https://maindavis.com/en/blog/wsl2_redteam_evasion/) — my earlier AF_VSOCK post.
