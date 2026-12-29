package main

// Everyday mail through the owner's Composio account (apps_direct.go). These
// tools have one name and a short description whichever of Composio's Google
// apps is connected, and take the place of that app's own.

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
)

const (
	kitGmail    = "gmail"
	kitGoogle   = "googlesuper" // all of Google Workspace in one sign-in
	gmailPrefix = "GMAIL_"

	mailListed = 40 // messages in one answer, without and with their text
	mailRead   = 15
)

// inGoogle are the apps a Google Workspace sign-in covers too.
var inGoogle = wordSet("gmail googlecalendar googledrive googledocs googlesheets")

type mailTool struct {
	name   string
	about  string
	fields string // the schema's properties
	needs  []string
}

const (
	mailRecipients = `"recipient_email":{"type":"string","description":"To: one address, or \"Name <address>\"."},"extra_recipients":{"type":"array","items":{"type":"string"},"description":"More To addresses."},"cc":{"type":"array","items":{"type":"string"}},"bcc":{"type":"array","items":{"type":"string"}}`
	mailHTML       = `"is_html":{"type":"boolean","description":"true if the text is HTML. Default false."}`
	mailBody       = `"subject":{"type":"string"},"body":{"type":"string"},` + mailHTML
	mailPage       = `"page_token":{"type":"string","description":"nextPageToken from the page before."}`
	mailLabels     = `"items":{"type":"string"},"description":"Label IDs, such as INBOX, UNREAD, STARRED, or one from GMAIL_LIST_LABELS."`
	mailFiles      = " To attach a file, use COMPOSIO_SEARCH_TOOLS instead."
)

// The names are the same in both of Composio's Google apps, after the prefix.
var mailTools = []mailTool{
	{"FETCH_EMAILS", "Search or list mail, newest first: sender, subject, date, labels and the first words of each. Set verbose for the full text, or read one with GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID.",
		`"query":{"type":"string","description":"Gmail search, such as \"in:inbox is:unread\", \"from:ann@example.com newer_than:7d\" or \"subject:invoice has:attachment\". Leave it out for all mail."},"max_results":{"type":"integer","minimum":1,"maximum":40,"description":"Default 10. At most 15 with verbose."},"verbose":{"type":"boolean","description":"true adds each message's full text. Default false."},"label_ids":{"type":"array",` + mailLabels + `},"include_spam_trash":{"type":"boolean"},` + mailPage, nil},
	{"FETCH_MESSAGE_BY_MESSAGE_ID", "Read one email in full.", `"message_id":{"type":"string"}`, []string{"message_id"}},
	{"FETCH_MESSAGE_BY_THREAD_ID", "Read a whole conversation.", `"thread_id":{"type":"string"},` + mailPage, []string{"thread_id"}},
	{"SEND_EMAIL", "Send a new email." + mailFiles, mailRecipients + "," + mailBody, []string{"recipient_email"}},
	{"REPLY_TO_THREAD", "Send a reply in a conversation." + mailFiles, `"thread_id":{"type":"string"},"message_body":{"type":"string"},` + mailHTML + "," + mailRecipients, []string{"thread_id", "message_body"}},
	{"FORWARD_MESSAGE", "Forward an email.", `"message_id":{"type":"string"},"recipients":{"type":"array","items":{"type":"string"}},"additional_text":{"type":"string","description":"What to write above it."},"cc":{"type":"array","items":{"type":"string"}},"bcc":{"type":"array","items":{"type":"string"}}`, []string{"message_id", "recipients"}},
	{"CREATE_EMAIL_DRAFT", "Write a draft. Nothing is sent. For a reply, give thread_id and leave the subject out." + mailFiles, mailRecipients + "," + mailBody + `,"thread_id":{"type":"string"}`, nil},
	{"UPDATE_DRAFT", "Change a draft. Read it first and give everything it should say.", `"draft_id":{"type":"string"},` + mailRecipients + "," + mailBody + `,"thread_id":{"type":"string"}`, []string{"draft_id"}},
	{"LIST_DRAFTS", "List the drafts, by ID.", `"max_results":{"type":"integer","minimum":1,"maximum":40},` + mailPage, nil},
	{"GET_DRAFT", "Read a draft.", `"draft_id":{"type":"string"}`, []string{"draft_id"}},
	{"SEND_DRAFT", "Send a draft as it is.", `"draft_id":{"type":"string"}`, []string{"draft_id"}},
	{"LIST_LABELS", "List the labels and their IDs.", "", nil},
	{"CREATE_LABEL", "Make a label.", `"label_name":{"type":"string"}`, []string{"label_name"}},
	{"BATCH_MODIFY_MESSAGES", "Label, archive or mark emails: remove INBOX to archive, remove UNREAD to mark as read, add STARRED to star.", `"messageIds":{"type":"array","items":{"type":"string"}},"addLabelIds":{"type":"array",` + mailLabels + `},"removeLabelIds":{"type":"array",` + mailLabels + `}`, []string{"messageIds"}},
	{"MOVE_TO_TRASH", "Move an email to the trash.", `"message_id":{"type":"string"}`, []string{"message_id"}},
	{"SEARCH_PEOPLE", "Find somebody's email address in the owner's Google contacts.", `"query":{"type":"string"}`, []string{"query"}},
}

func (m mailTool) schema() json.RawMessage {
	needs := ""
	if len(m.needs) > 0 {
		raw, _ := json.Marshal(m.needs)
		needs = `,"required":` + string(raw)
	}
	return json.RawMessage(`{"type":"object","properties":{` + m.fields + `}` + needs + `}`)
}

// mailKit is the connected app a Composio account reaches Gmail through, or "".
func (a *appAccount) mailKit() string {
	for _, kit := range []string{kitGmail, kitGoogle} {
		if t := a.Toolkits[kit]; t != nil && t.Connected {
			return kit
		}
	}
	return ""
}

// mailOffers are these tools for an agent, and the slugs they stand for.
func (a *appAccount) mailOffers(agent string) (out []appOffer, instead map[string]bool) {
	instead = map[string]bool{}
	kit := a.mailKit()
	if kit == "" {
		return
	}
	for _, m := range mailTools {
		slug := strings.ToUpper(kit) + "_" + m.name
		instead[slug] = true
		if o, ok := a.directOffer(agent, slug, m.schema()); ok {
			o.name, o.tool.Description = gmailPrefix+m.name, "Gmail: "+m.about
			out = append(out, o)
		}
	}
	return
}

// mailArguments fits a call to one of Google's mail tools.
func mailArguments(slug string, args map[string]any) error {
	kit := toolkitOf(slug)
	if kit != kitGmail && kit != kitGoogle {
		return nil
	}
	if strings.HasSuffix(slug, "_FETCH_EMAILS") {
		// The raw message is many times the size of its text.
		args["include_payload"] = false
		full, _ := args["verbose"].(bool)
		args["verbose"] = full
		most, count := mailListed, 10
		if full {
			most = mailRead
		}
		if n, ok := args["max_results"].(float64); ok {
			count = int(n)
		}
		args["max_results"] = min(max(count, 1), most)
	}
	// The trash has a switch of its own.
	for key, value := range args {
		if key = strings.ToLower(strings.ReplaceAll(key, "_", "")); key != "addlabelids" {
			continue
		}
		labels, ok := value.([]any)
		if !ok {
			labels = []any{value}
		}
		if slices.ContainsFunc(labels, func(v any) bool {
			label, _ := v.(string)
			return strings.EqualFold(strings.TrimSpace(label), "TRASH")
		}) {
			return plainError("The trash isn't a label here. Use GMAIL_MOVE_TO_TRASH. If you don't have it, your owner can turn on \"Allow deleting and clearing\": " + toolkitLink(kit))
		}
	}
	return nil
}

// draftShown is what a draft says now, for the question before it is sent.
func (h *appsHub) draftShown(ctx context.Context, o appOffer, account string, id any) (map[string]any, error) {
	slug := strings.TrimSuffix(o.slug, "SEND_DRAFT") + "GET_DRAFT"
	result, _, err := h.call(ctx, o.account, composioExecute, composioCall(slug, account, map[string]any{"draft_id": id}), true)
	if err != nil {
		return nil, err
	}
	text, err := h.directAnswer(ctx, o.account, slug, result)
	if err != nil {
		return nil, err
	}
	var draft struct {
		Message struct {
			To, Cc, Bcc, Subject string
			Text                 string `json:"messageText"`
			Files                []struct {
				Name string `json:"filename"`
			} `json:"attachmentList"`
		} `json:"message"`
	}
	m := &draft.Message
	if json.Unmarshal([]byte(text), &draft) != nil || m.To+m.Cc+m.Bcc == "" {
		return nil, plainError("Azaris couldn't read who this draft goes to, so it wasn't sent. Check it with GMAIL_GET_DRAFT.")
	}
	shown := map[string]any{}
	for key, value := range map[string]string{"to": m.To, "cc": m.Cc, "bcc": m.Bcc, "subject": m.Subject, "body": m.Text} {
		if value != "" {
			shown[key] = value
		}
	}
	var files []any
	for _, f := range m.Files {
		files = append(files, f.Name)
	}
	if files != nil {
		shown["attachments"] = files
	}
	return shown, nil
}
