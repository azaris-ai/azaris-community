# Connect an AI model

Run `make live` and open [Community](http://127.0.0.1:3210). This replaces Replay on port 3210. Select an agent and open **Agent settings → AI model**. You sign in to a plan once, and every agent can use it. Each agent still picks its own model, from any plan you are signed in to. API keys belong to the agent you add them to. A new agent follows the main agent until you pick a model for it. **Use for all agents** gives every agent this agent’s model and connection. **Use main agent settings** makes an agent follow the main agent again. **Disconnect** signs out of a plan for all agents. An agent that used it goes on with another plan you are signed in to, and otherwise waits until you pick a model. If you remove the key an agent uses, the same happens. Local mode uses Ollama and keeps its separate memory store.

## Use a subscription

This is for your own plan on your own computer, not for a service you run for others. Your agreement with the provider applies, with its limits and billing, and the provider can change what it allows. The Community license doesn’t pass on any provider’s approval, account or sign-in client: if you publish a changed version or host one, you need your own. Every agent can use a plan you connect, also in routines and channels.

### ChatGPT

1. Choose **Connect ChatGPT** and then **Continue with ChatGPT**. OpenAI’s own page opens in your browser. Sign in there and allow Azaris to use your plan.
2. The browser comes back to Azaris, the dialog closes by itself and the agent switches to the plan. Your agents’ work now counts toward your plan’s limits.
3. **Manage usage** opens the page where ChatGPT shows how much of your plan is left, and where you can set a limit for Azaris alone. When a limit is reached, the chat says so and links there.
4. To see what is left in Azaris too, choose **Show what’s left**. OpenAI tells it only to its own Codex, so this is a second sign-in, with a one-time code and the same ChatGPT account. It uses OpenAI’s [Codex app-server](https://developers.openai.com/codex/app-server), which OpenAI allows in apps on your own computer and not in hosted services. Your agents don’t run on it. It reads the limits, and spends a saved reset when you choose **Use a usage reset**. It ends when you disconnect ChatGPT or switch to another account.

If your browser runs on another computer than Azaris, it can’t come back after the sign-in. It then shows a page that can’t be reached. Choose **Is your browser on another computer?** in the dialog and paste the whole address of that page. Treat it like a password until you have done so.

**Switch account** signs in with another ChatGPT account or workspace, and the old one keeps working until you are done. **Disconnect** also ends the sign-in at OpenAI. You can end it there too, under the connected apps in ChatGPT’s settings. A sign-in that isn’t used is renewed by Azaris while it runs. After 30 days switched off you sign in again.

This is OpenAI’s [sign-in for apps that run on your own computer](https://developers.openai.com/siwc/token-sharing-open-source). Some plans and workspaces don’t allow it, and it can’t make pictures: connect an OpenAI key for those.

### Grok

1. Choose **Connect Grok**. Copy the one-time code, open xAI’s page and enter it there. Use your own eligible account and keep the code private. Never paste a session token into Community.
2. The dialog closes by itself once you approve, and the agent switches to the plan. **Reconnect** keeps the old sign-in working until the new one is approved.
3. Send a short message to confirm your account can use the selected model. Plan limits apply.

### Claude

1. Choose **Connect Claude** and then **Open Claude**. Approve the sign-in on Claude’s site with the account you want to use. Keep the link and code private.
2. Paste the authentication code into the **Connect Claude** dialog and click **Connect**. Community passes it to Claude Code in the Live container. If the sign-in expires after 15 minutes, start again.
3. After verification, Community switches this agent’s chats, scheduled routines and connected messaging channels to Claude automatically. Send a short message to check access. Your other agents can pick Claude models too. The account on your host machine is separate.

**Claude** uses the [experimental Hermes DirectSDK plugin](https://github.com/NousResearch/hermes-official-plugins/tree/4ddf7c2c7ed6d4664e7c17b24f17c20e94225116/claude-subscription-directsdk) and the unmodified Claude Code CLI. The CLI owns sign-in. The plugin uses the plan’s Agent SDK allowance. Community requests that the plugin stop when it detects paid extra usage. The turn that crosses the limit may still incur a charge. Review extra usage in Claude before connecting. See [Anthropic’s authentication guidance](https://code.claude.com/docs/en/legal-and-compliance).

Keep codes and sign-in links out of chat, screenshots, recordings and logs. For a new sign-in after expiry, reopen **AI model** and choose **Reconnect**. No fallback key is activated.

## Use an API key

Choose **Add a key** and pick Claude, xAI, OpenRouter or OpenAI. The dialog links to the page that makes the key and says how it is billed. Paste the key and choose **Connect**. Community checks it first without generating a reply, then switches the agent to it. A public model listing cannot prove the server accepted your key, so test with a short message. API requests may incur charges.

For Claude API billing, use an Anthropic API key. Anthropic explains [eligibility and billing steps](https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans). Check the credit balance in the organization that issued your key.

### Optional OpenAI-compatible endpoint

Set the base URL in the shell that starts Live. Replace the example with a server you trust with your key and chat context.

```sh
AZARIS_CUSTOM_BASE_URL=https://models.example.com/v1 make live
```

Use a public HTTPS hostname on port 443. Keep credentials, query strings and fragments out of the URL. **Add a key** then lists your endpoint. Enter its key and the model ID your server uses. Supply the same setting each time you start Live. Changing the endpoint requires a new key entry.

## Choose a model and effort in chat

The model button under the message box lists every model your connections offer: each saved key's own list and each signed-in plan. Search, filter or star a favorite. The label on each row shows which plan or key pays. If a new model is missing, search for its exact ID and pick it.

- **Agent default** changes the model for all of this agent's chats, routines and connected messaging channels. It takes effect when running work finishes.
- **This chat only** changes just the open chat from its next message. It offers models from the connection the agent uses now. If you later move the agent to another connection, the chat follows the agent.

**Effort** sets how hard the agent thinks. The button next to the model changes the open chat. **Agent settings → AI model → Effort** changes the agent's default. Higher effort is slower and uses more of your plan or key. **Max** appears for models that support it, and some models ignore effort. Local Ollama has neither control.

**Fast mode** is for a connected ChatGPT plan. Supported models answer sooner and use more of your plan. It applies to all of this agent's replies from the next message, and other models ignore it. The setting is `{"action":"fast","provider":"chatgpt","fast":true}` on `/api/setup`.

A plan may refuse a model it does not include. Send a short message after switching to check.

## Switch or disconnect

Pause routines before removing the active model. Scheduled runs can fail until you reconnect. Community never switches to another saved provider automatically. **Remove** deletes a saved API key from Community. **Disconnect** signs out of the plan locally. To revoke access or cancel a subscription, use the provider’s dashboard. Read the [local storage and backup precautions](../SECURITY.md) before sharing a device.
