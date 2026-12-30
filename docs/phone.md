# Use CatBox on your phone

Your computer does the work; the phone is a remote. Set up Tailscale once so the phone can reach the computer from anywhere, then install the Android app (or add CatBox to an iPhone's home screen).

## 1. Tailscale (once, about 5 minutes)

[Tailscale](https://tailscale.com) is a free private network between your own devices. It also gives CatBox a real HTTPS certificate, so the phone never shows a security warning.

1. **Create an account** at [tailscale.com](https://tailscale.com) (the free Personal plan is enough). Sign in with Google, Microsoft, GitHub or Apple.
2. **Computer:** install Tailscale and sign in.
   - macOS: Mac App Store, or [tailscale.com/download](https://tailscale.com/download)
   - Windows: `winget install Tailscale.Tailscale`, or [tailscale.com/download](https://tailscale.com/download)
3. **Phone:** install Tailscale from Google Play or the App Store, sign in with **the same account**, and switch it on.
4. **Turn on HTTPS certificates:** open the [DNS page](https://login.tailscale.com/admin/dns) of the Tailscale admin console. Keep MagicDNS on, and under **HTTPS Certificates** click **Enable**.
5. **Restart CatBox** so it picks up the certificate:
   ```bash
   node $HOME/CatBox/platform/bin/start.mjs restart
   ```

To check: in CatBox open **CatBox › System › Settings › Connections › Devices › Pair a new one**. The first link should end in `.ts.net`.

Without Tailscale, CatBox still works on the same Wi‑Fi through the computer's local address. That address uses a self-signed certificate: the Android app trusts it on its own, but a browser warns "Your connection is not private". Tap **Advanced**, then **Proceed**.

## 2a. Android: install the app

The app is in this repository's [Releases](https://github.com/guigulaoshi/catbox/releases) (`CatBox.apk`). It goes on over USB with `adb`, and pairs itself in the same step.

1. **Turn on USB debugging** on the phone: Settings › About phone › tap **Build number** 7 times. Then Settings › System › Developer options › turn on **USB debugging**.
2. **Connect** the phone to the computer with a USB cable. When the phone asks "Allow USB debugging?", tap **Allow** (tick "Always allow from this computer").
3. **Tell your agent:** "Install the CatBox app on my phone." It runs:
   ```bash
   node $HOME/CatBox/platform/bin/phone.mjs
   ```
   If `adb` is missing it prints the command to install it. Otherwise it downloads the latest app, installs it and pairs it with this computer. The app opens already connected.

To update the app later, check and install over the air in the phone app under **Settings › General › Android app**, or run `phone.mjs` again to reinstall over USB. Your pairing stays either way.

One phone can use several computers: run the same command on each computer that has CatBox. The app remembers all of them; tap the computer name at the top left of the screen to switch, add or remove one. If the current computer is off, the “can’t connect” screen and the offline bar both offer **Switch computer**.

## 2b. iPhone and iPad: add to home screen

1. In CatBox open **CatBox › System › Settings › Connections › Devices › Pair a new one**.
2. Open the first link in **Safari** on the phone and type the 6-digit code shown on the computer.
3. Tap **Share › Add to Home Screen**. Open CatBox from that icon from now on.

## Good to know

- It works offline: chats you have opened stay readable, and you can write drafts, start chats and send messages. They are kept on the phone and delivered once it reaches the computer.
- A chat opens with its recent messages. Scroll up to load older ones.
- Pairing codes last 10 minutes and work once.
- Pages you have opened stay readable on the phone when the computer is off or out of reach (over Tailscale).
- Pick how the Android app notifies you under CatBox › System › Settings › General › Notifications: **Only when needed** (a chat is waiting for your answer, finished, or stopped with an error; can be a few minutes late when the phone is saving power), **Never**, or **Always on** (one notification stays in the shade showing what CatBox is doing, and alerts arrive right away).
- To cut a phone off, click **Remove** next to it under CatBox › System › Settings › Connections › Devices.
