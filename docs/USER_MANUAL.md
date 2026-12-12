# WhatsApp Assistant — User Manual

Version 1.3 · 12 December 2026 · For business owners and platform administrators. No technical knowledge needed.

## Contents

- Part 1: What the assistant does
- Part 2: For business owners (the Tenant Portal)
- Part 3: For platform administrators (the Admin Portal)
- Part 4: Questions and problems
- Part 5: Words used in this manual

## Part 1: What the assistant does

The WhatsApp Assistant answers some WhatsApp messages for you automatically, so you don't have to reply to every "Hi" or "Happy birthday" yourself.

It works like a helper sitting next to your phone:

1. A message arrives on your WhatsApp number.
2. The assistant checks your rules. For example, it never replies to people you have blocked, and it never replies to the same person too often.
3. It reads the message and decides what kind of message it is: a greeting, a question, something else.
4. If it is confident it can answer, it waits a few seconds, shows "typing...", and sends a short, friendly reply in your name.
5. If it is not sure, it **does not reply**. It saves the message so you can deal with it yourself.

Every message is recorded with what the assistant did, so you can always check.

> **Out of the box the assistant is careful.** It only answers greetings and well-wishes ("Hi", "Good morning", "Happy Deepavali"). Everything else is left for you. An administrator can widen this later.

### Who uses what

| You are... | You use... | Address |
|---|---|---|
| A business owner whose WhatsApp is being answered | The **Tenant Portal** | `https://<your-site>/portal/login` |
| The person who runs the service for everyone | The **Admin Portal** | `https://<your-site>/admin/login` |

Your administrator will tell you the real web address to use.

## Part 2: For business owners (the Tenant Portal)

### 2.1 Logging in for the first time

You will receive an email from the service with a link to set your password.

1. Open the email and click the link. A page titled **Set a new password** opens.
2. Type a new password into **New password**, and the same password again into **Confirm new password**.
3. Click **Set new password**. You will see "Your password has been updated."
4. Go to the Tenant Portal login page.
5. Enter your **Email** and **Password**, then click **Log in**.

You will now see the page **Your WhatsApp Assistant**. It has four sections, described below:

- WhatsApp Session
- Recent Messages
- Correction rules
- Contacts

> **The link in the email only works for a limited time.** If it has expired, ask for a new one. See "Forgot your password" below.

### 2.2 Connecting your WhatsApp (scanning the QR code)

The assistant needs to be linked to your WhatsApp, the same way WhatsApp Web is. You do this once.

1. Have your phone ready, with WhatsApp open and connected to the internet.
2. In the **WhatsApp Session** section, click **New Session**.
3. After a few seconds, a square black-and-white code (a QR code) appears.
4. On your phone, open WhatsApp and go to **Settings**, then **Linked Devices**, then **Link a Device**.
5. Point your phone's camera at the code on the screen.
6. Wait until **Status** changes to **CONNECTED**. Your phone number appears next to it.

That's it. The assistant is now working.

> **Tip:** the code refreshes about every 20 seconds, and the page shows the newest one automatically. If scanning fails, just wait for the next code and try again.

In your phone's **Linked Devices** list, the assistant shows up under your business name. Don't remove it from that list, or the assistant stops working.

### 2.3 What the session status means

| Status | What it means | What you should do |
|---|---|---|
| **PENDING_QR** | Waiting for you to scan the code | Scan the code (see 2.2) |
| **CONNECTED** | Working normally | Nothing |
| **DISCONNECTED** | Briefly lost connection, for example your phone was offline | Usually nothing: it reconnects by itself. If it stays like this for more than an hour, contact your administrator |
| **LOGGED_OUT** | WhatsApp has unlinked the assistant | Click **Reconnect device** and scan the new code |

When the assistant gets logged out, you also receive an email telling you so.

> **You can have only one connection.** Once you are connected, the **New Session** button disappears on purpose. To re-link, use **Reconnect device** (it appears when the status is LOGGED_OUT). Connecting the same number twice makes the two connections knock each other off.

### 2.4 Checking what the assistant did (Recent Messages)

The **Recent Messages** table lists the latest messages your number received, newest first:

| Column | Meaning |
|---|---|
| **From** | Who sent the message (their WhatsApp ID, usually their phone number) |
| **Status** | What the assistant did. See the next table |
| **Language** | The language it detected, if any |
| **Reply** | The reply it sent, or suggested |
| **Time** | When the message arrived |

| Status | Meaning |
|---|---|
| **AUTO_REPLIED** | The assistant answered this message for you |
| **FLAGGED_FOR_REVIEW** | The assistant wasn't sure, so it did not reply. **You should answer this one yourself** on your phone |
| **SKIPPED** | The assistant deliberately ignored it. For example: a group message, a blocked contact, someone it already replied to recently, or a message that wasn't a greeting |

> **Check FLAGGED_FOR_REVIEW messages regularly.** They are people waiting for a real answer from you.

### 2.5 Teaching the assistant fixed answers (Correction rules)

A correction rule tells the assistant: "when a message contains this word, always do this". Rules are checked **before** the AI reads the message, so they always win.

To add a rule:

1. In **Correction rules**, type a word or short phrase into **Pattern (regex)**. For example: `price`.
2. Choose what should happen:
   - **SKIP_REPLY**: never reply to messages containing it. Good for topics you always want to handle yourself.
   - **FORCE_GREETING**: always send the standard reply "Thank you for your message!"
   - **FORCE_CATEGORY**: never auto-reply; mark it **FLAGGED_FOR_REVIEW** so you see it.
3. Click **Add**.

To remove a rule, click **Delete** next to it.

> **Keep patterns to plain words.** Capital letters don't matter: `price` also matches "PRICE" and "Price?". But some symbols have special meanings in this box: `. ? * + ( ) [ ] |`. If a pattern doesn't behave the way you expect, use plain letters and spaces only, or ask your administrator.

### 2.6 Blocking or allowing people (Contacts)

1. In **Contacts**, type a phone number with country code and no `+` or spaces into **Phone number or JID**. For example: `6591234567`.
2. Optionally type a name into **Label (optional)** so you remember who it is.
3. Choose **BLOCK** (the assistant never replies to this person) or **ALLOW**.
4. Click **Add**.

To undo, click **Remove** next to the contact.

**ALLOW** only matters if your administrator has set your assistant to "Only allow-listed contacts". In that mode, the assistant replies **only** to people on your ALLOW list.

> **Block always wins.** If a person is on both lists, they are blocked.

### 2.7 Changing how your assistant talks (ask your administrator)

These settings are changed by your administrator, not in the Tenant Portal:

- the assistant's name;
- whose behalf it replies on;
- what your business does;
- extra instructions;
- whether it answers personal chats and group chats;
- whether it only answers greetings;
- how often it may reply to the same person.

Tell your administrator what you want, for example: "Call yourself Aria, say you're replying on behalf of Alex, and mention we do BBQ catering in Singapore."

### 2.8 Forgot your password

1. On the login page, click **Forgot password?**
2. Enter your email and click **Send reset link**.
3. Follow the link in the email (see 2.1, steps 1 to 3).

For your security, the page always says "If that account exists, a password reset email is on its way". It says this whether or not the email address is registered.

### 2.9 Logging out

Click **Log out** at the top right. Do this on shared computers.

## Part 3: For platform administrators (the Admin Portal)

The Admin Portal is where you set up and look after every business (called a **tenant**) using the service. At the top are three pages: **Tenants**, **Audit Log** and **System Health**.

Your own administrator account is created once by the technical team during setup. Log in at the Admin Portal address with **Email** and **Password**. It has its own **Forgot password?** link.

### 3.1 Adding a new business (tenant), start to finish

1. Go to **Tenants**. Type the business name into **New tenant name** and click **Create**.
2. Click the new business in the list to open its page.
3. In **Login email**, enter the owner's email address and click **Save**. You'll see "Login email saved."
4. Click **Send password reset**. The owner receives the email described in section 2.1.
5. Fill in **Assistant persona** (see 3.2) and click **Save**.
6. Connect their WhatsApp in one of two ways:
   - **With the owner present:** under **WhatsApp sessions**, click **New session** and let them scan the code (as in 2.2).
   - **Owner does it themselves:** they log in to the Tenant Portal and follow 2.2.

### 3.2 Assistant settings

On a tenant's page, the **Assistant persona** section controls how the assistant speaks and where it replies.

| Setting | What it does | Advice |
|---|---|---|
| **Assistant name** | The name the assistant uses for itself | Without one, it may answer "what's your name?" with the AI's technical name. Always fill this in |
| **Replying on behalf of** | The person it speaks for | Usually the owner's first name |
| **About you / your business** | One or two sentences of background | e.g. "Runs a BBQ catering business in Singapore." |
| **Extra instructions** | Any house rules | e.g. "Always confirm the event date before quoting." These apply to every reply. While **Only auto-reply to greetings and well-wishes** is ticked, the assistant just greets back (or says thank you for a wish), whatever the instructions say |
| **Direct messages (1-to-1 chats)** | Untick to stop replying to personal chats entirely | |
| **Group chats** | **Never reply in groups**, **Only when someone @-mentions me**, or **Reply to every group message** | **Never** is recommended. "Every group message" is very noisy |
| **Only auto-reply to greetings and well-wishes** | When ticked, everything except greetings is left for the owner | On by default. Untick only when the owner is happy with the assistant's answers |
| **Reply policy** | **Anyone except blocked contacts**, or **Only allow-listed contacts** | Use allow-list for a very cautious start |
| **Max auto-replies per contact per hour** | A safety cap | Stops two auto-reply systems replying to each other forever |

Click **Save** when done. WhatsApp Status posts and newsletters are never answered, whatever the settings.

Also on the tenant page:

- **Rate limit (minutes)**: after replying to a person, the assistant won't auto-reply to that same person again for this long. The default is 1440 minutes (one day).
- **Correction rules**, **Contacts** and **Recent Messages** work exactly as in Part 2.
- **API key**: a technical credential for direct system access. Only share it with the technical team.

### 3.3 Suspending a business

Click **Suspend** on the tenant's page to stop the owner logging in to the Tenant Portal. Click **Reactivate** to undo.

> **Suspending only blocks the Tenant Portal login.** It deletes nothing, and the WhatsApp assistant **keeps replying**. To stop replies, the owner can remove the linked device on their phone (WhatsApp, then **Settings**, then **Linked Devices**).

### 3.4 Reconnecting a business

If a tenant's session shows **LOGGED_OUT**, click **Reconnect** under **WhatsApp sessions** and have the owner scan the new code. The owner can also do this from their own portal.

### 3.5 Audit Log

The **Audit Log** lists every change made by an administrator: who did it (**Actor**), what they did (**Action**), what it affected (**Target**) and **When**. Use it to answer "who changed this setting?".

Changes made by business owners in their own portal (rules, contacts, reconnects) are **not** recorded here yet.

### 3.6 System Health

The **System Health** page refreshes itself every few seconds:

- **Incoming Queue**: messages waiting to be read by the assistant.
- **Reply Queue**: replies waiting to be sent.
- **Ollama**: the AI engine. It should say **Reachable**.

Small numbers that go up and down are normal. If a queue keeps growing, or Ollama says **Unreachable**, contact the technical team.

## Part 4: Questions and problems

**The assistant didn't reply to someone. Is it broken?**
Usually not. Open **Recent Messages** and look at the status. Common reasons are:

- it wasn't a greeting (with "greetings only" on);
- it already replied to that person within the rate-limit window;
- the message came from a group;
- the person is blocked;
- the AI wasn't confident enough (FLAGGED_FOR_REVIEW).

**Why wasn't a photo answered?**
The assistant looks at photos and their captions. With "greetings only" on, it answers only photos that are a greeting or a wish, such as a birthday card. Other photos appear in **Recent Messages** as SKIPPED. Photos take longer to handle than text, so a reply to one can take a few minutes.

Some setups use a smaller AI that can't see pictures. There, a photo with no caption is never answered: it appears as FLAGGED_FOR_REVIEW so you can reply yourself.

**I log in, the page flashes, and I'm back at the login screen.**
Your password was accepted, but the site isn't set up correctly for secure logins. This is a server setting, not your password. Tell your administrator (technical detail for them: README, Going live, Troubleshooting).

**The assistant said something wrong.**
Tell your administrator. They can adjust the persona and instructions, or add a correction rule so that topic is never auto-answered.

**I changed my phone or reinstalled WhatsApp.**
The status will usually become LOGGED_OUT. Click **Reconnect device** and scan again.

**Can I see the whole conversation?**
Not yet. The portal shows individual messages. Full conversation threads are planned.

**Is my WhatsApp at risk?**
Any automated replies carry some risk of WhatsApp restricting a number. The assistant reduces this by behaving like a person: it waits, shows "typing...", replies only occasionally, and stays quiet when unsure. Using a dedicated business number is safest.

## Part 5: Words used in this manual

| Word | Meaning |
|---|---|
| **Tenant** | One business using the service, with its own WhatsApp number and settings |
| **Session** | The link between the assistant and a WhatsApp number |
| **QR code** | The square code you scan with your phone to link WhatsApp |
| **JID** | WhatsApp's internal ID for a person or group. For people, it usually starts with their phone number |
| **Rate limit** | How long the assistant waits before auto-replying to the same person again |
| **Correction rule** | A fixed instruction that overrides the AI for messages containing a word or phrase |
| **Persona** | The name, background and instructions that shape how the assistant speaks |
| **Suspend** | Block a business owner's portal login without deleting anything |

## About this manual

This manual describes the screens as they are in version 1.3. It is kept up to date with the product: whenever a screen, button or setting changes, the manual changes with it. Maintainers: edit `docs/USER_MANUAL.md` and run `npm run docs` to regenerate this Word file. Never edit the Word file directly.
