package lamassu_test

import lamassu "github.com/JacobLey/leyman/tools/lamassu/go"

// These are vector policies written with the builder, which TestBuilderMatchesVectors compares with the vectors'
// documents. They leave out what a document leaves out.

//nolint:exhaustruct_v5,funlen,dupl // A vector written out whole, repeating what the vectors repeat, and leaving out what it leaves out
func domainPolicy() map[string]any {
	return lamassu.BuildPolicy(lamassu.PolicyInput{
		Subject: "string",
		Facts: []lamassu.FactInput{
			{Name: "memberWorkspaces", Type: lamassu.TypeStringSet},
			{Name: "adminOrgs", Type: lamassu.TypeStringSet},
			{Name: "suspended", Type: lamassu.TypeBoolean},
		},
		Resources: map[string]lamassu.ResourceInput{
			"folder": {
				Key:       []string{"id"},
				Columns:   map[string]lamassu.ValueType{"id": "string", "workspaceId": "string", "orgId": "string", "name": "string"},
				Immutable: []string{"workspaceId", "orgId"},
				Facts: []lamassu.RowFactInput{
					{
						Name:     "orgAncestors",
						Key:      []string{"orgId"},
						Type:     lamassu.TypeStringSet,
						Relation: "key",
					},
				},
				Views: map[string]lamassu.ViewInput{
					"envelope": {
						Columns: []string{"id", "workspaceId", "orgId", "name"},
						Allow: []lamassu.Rule{
							{Name: "member", Condition: lamassu.In(lamassu.Col("workspaceId"), lamassu.Fact("memberWorkspaces")), Reason: "not-a-member"},
							{Name: "orgAdmin", Condition: lamassu.Intersects(lamassu.Fact("orgAncestors"), lamassu.Fact("adminOrgs"))},
						},
						Deny: []lamassu.Rule{
							{Name: "suspended", Condition: lamassu.Is(lamassu.Fact("suspended")), Reason: "suspended"},
						},
						Boundary: []lamassu.Rule{
							{Name: "member", Condition: lamassu.In(lamassu.Col("workspaceId"), lamassu.Fact("memberWorkspaces"))},
						},
					},
				},
			},
			"document": {
				Key:       []string{"id"},
				Columns:   map[string]lamassu.ValueType{"id": "string", "folderId": "string?", "workspaceId": "string", "orgId": "string", "title": "string", "body": "string", "createdBy": "string", "createdAt": "timestamp", "archivedAt": "timestamp?"},
				Immutable: []string{"workspaceId", "orgId", "createdBy", "createdAt", "folderId"},
				Facts: []lamassu.RowFactInput{
					{
						Name:     "share",
						Key:      []string{"id"},
						Type:     lamassu.RecordType{Fields: map[string]lamassu.ValueType{"views": lamassu.TypeStringSet, "expiresAt": lamassu.TypeTimestamp.Nullable()}, Nullable: true},
						Relation: "keyAndSubject",
					},
					{
						Name:     "legalHold",
						Key:      []string{"id"},
						Type:     lamassu.TypeBoolean,
						Relation: "key",
					},
					{
						Name:     "orgAncestors",
						Key:      []string{"orgId"},
						Type:     lamassu.TypeStringSet,
						Relation: "key",
					},
				},
				Views: map[string]lamassu.ViewInput{
					"envelope": {
						Columns: []string{"id", "title", "folderId", "workspaceId", "orgId", "createdBy", "createdAt"},
						Allow: []lamassu.Rule{
							{Name: "author", Condition: lamassu.Eq(lamassu.Col("createdBy"), lamassu.Subject())},
							{Name: "member", Condition: lamassu.In(lamassu.Col("workspaceId"), lamassu.Fact("memberWorkspaces")), Reason: "not-a-member"},
							{Name: "shared", Condition: lamassu.And(
								lamassu.Not(lamassu.IsNull(lamassu.Fact("share"))),
								lamassu.In(lamassu.Literal("envelope"), lamassu.FactField("share", "views")),
								lamassu.Or(
									lamassu.IsNull(lamassu.FactField("share", "expiresAt")),
									lamassu.Gt(lamassu.FactField("share", "expiresAt"), lamassu.Now()),
								),
							)},
							{Name: "inVisibleFolder", Condition: lamassu.Visible("folder.envelope", "folderId")},
						},
						Deny: []lamassu.Rule{
							{Name: "suspended", Condition: lamassu.Is(lamassu.Fact("suspended")), Reason: "suspended"},
						},
						Boundary: []lamassu.Rule{
							{Name: "author", Condition: lamassu.Eq(lamassu.Col("createdBy"), lamassu.Subject())},
							{Name: "member", Condition: lamassu.In(lamassu.Col("workspaceId"), lamassu.Fact("memberWorkspaces"))},
							{Name: "orgMember", Condition: lamassu.Intersects(lamassu.Fact("orgAncestors"), lamassu.Fact("adminOrgs"))},
						},
					},
					"body": {
						Columns: []string{"id", "body"},
						Allow: []lamassu.Rule{
							{Name: "author", Condition: lamassu.Eq(lamassu.Col("createdBy"), lamassu.Subject())},
							{Name: "member", Condition: lamassu.In(lamassu.Col("workspaceId"), lamassu.Fact("memberWorkspaces"))},
							{Name: "orgAdmin", Condition: lamassu.Intersects(lamassu.Fact("orgAncestors"), lamassu.Fact("adminOrgs"))},
							{Name: "shared", Condition: lamassu.And(
								lamassu.Not(lamassu.IsNull(lamassu.Fact("share"))),
								lamassu.In(lamassu.Literal("body"), lamassu.FactField("share", "views")),
								lamassu.Or(
									lamassu.IsNull(lamassu.FactField("share", "expiresAt")),
									lamassu.Gt(lamassu.FactField("share", "expiresAt"), lamassu.Now()),
								),
							)},
						},
						Deny: []lamassu.Rule{
							{Name: "legalHold", Condition: lamassu.Is(lamassu.Fact("legalHold")), Reason: "legal-hold"},
							{Name: "suspended", Condition: lamassu.Is(lamassu.Fact("suspended")), Reason: "suspended"},
						},
						Boundary: []lamassu.Rule{
							{Name: "author", Condition: lamassu.Eq(lamassu.Col("createdBy"), lamassu.Subject())},
							{Name: "member", Condition: lamassu.In(lamassu.Col("workspaceId"), lamassu.Fact("memberWorkspaces"))},
						},
					},
				},
			},
			"attachment": {
				Key:       []string{"id"},
				Columns:   map[string]lamassu.ValueType{"id": "string", "documentId": "string", "filename": "string", "malware": "boolean"},
				Immutable: []string{"documentId"},
				Views: map[string]lamassu.ViewInput{
					"content": {
						Columns: []string{"id", "documentId", "filename"},
						Allow: []lamassu.Rule{
							{Name: "documentBody", Condition: lamassu.Visible("document.body", "documentId")},
						},
						Deny: []lamassu.Rule{
							{Name: "malware", Condition: lamassu.Is(lamassu.Col("malware")), Reason: "malware"},
						},
						Boundary: []lamassu.Rule{
							{Name: "documentBody", Condition: lamassu.Visible("document.body", "documentId")},
						},
					},
				},
			},
		},
	})
}

//nolint:exhaustruct_v5,funlen,dupl,maintidx // A vector written out whole, repeating what the vectors repeat, and leaving out what it leaves out
func writesPolicy() map[string]any {
	return lamassu.BuildPolicy(lamassu.PolicyInput{
		Subject: "string",
		Facts: []lamassu.FactInput{
			{Name: "memberWorkspaces", Type: lamassu.TypeStringSet},
			{Name: "adminOrgs", Type: lamassu.TypeStringSet},
			{Name: "suspended", Type: lamassu.TypeBoolean},
		},
		Resources: map[string]lamassu.ResourceInput{
			"folder": {
				Key:       []string{"id"},
				Columns:   map[string]lamassu.ValueType{"id": "string", "workspaceId": "string", "orgId": "string", "name": "string"},
				Immutable: []string{"workspaceId", "orgId"},
				Facts: []lamassu.RowFactInput{
					{
						Name:     "orgAncestors",
						Key:      []string{"orgId"},
						Type:     lamassu.TypeStringSet,
						Relation: "key",
					},
				},
				Views: map[string]lamassu.ViewInput{
					"envelope": {
						Columns: []string{"id", "workspaceId", "orgId", "name"},
						Allow: []lamassu.Rule{
							{Name: "member", Condition: lamassu.In(lamassu.Col("workspaceId"), lamassu.Fact("memberWorkspaces")), Reason: "not-a-member"},
							{Name: "orgAdmin", Condition: lamassu.Intersects(lamassu.Fact("orgAncestors"), lamassu.Fact("adminOrgs"))},
						},
						Deny: []lamassu.Rule{
							{Name: "suspended", Condition: lamassu.Is(lamassu.Fact("suspended")), Reason: "suspended"},
						},
						Boundary: []lamassu.Rule{
							{Name: "member", Condition: lamassu.In(lamassu.Col("workspaceId"), lamassu.Fact("memberWorkspaces"))},
						},
					},
				},
			},
			"attachment": {
				Key:       []string{"id"},
				Columns:   map[string]lamassu.ValueType{"id": "string", "documentId": "string", "filename": "string", "malware": "boolean"},
				Immutable: []string{"documentId"},
				Views: map[string]lamassu.ViewInput{
					"content": {
						Columns: []string{"id", "documentId", "filename"},
						Allow: []lamassu.Rule{
							{Name: "documentBody", Condition: lamassu.Visible("document.body", "documentId")},
						},
						Deny: []lamassu.Rule{
							{Name: "malware", Condition: lamassu.Is(lamassu.Col("malware")), Reason: "malware"},
						},
						Boundary: []lamassu.Rule{
							{Name: "documentBody", Condition: lamassu.Visible("document.body", "documentId")},
						},
					},
				},
			},
			"document": {
				Key:       []string{"id"},
				Columns:   map[string]lamassu.ValueType{"id": "string", "folderId": "string?", "workspaceId": "string", "orgId": "string", "title": "string", "body": "string", "createdBy": "string", "createdAt": "timestamp", "archivedAt": "timestamp?", "status": "string"},
				Immutable: []string{"workspaceId", "orgId", "createdBy", "createdAt"},
				Facts: []lamassu.RowFactInput{
					{
						Name:     "share",
						Key:      []string{"id"},
						Type:     lamassu.RecordType{Fields: map[string]lamassu.ValueType{"views": lamassu.TypeStringSet, "expiresAt": lamassu.TypeTimestamp.Nullable()}, Nullable: true},
						Relation: "keyAndSubject",
					},
					{
						Name:     "legalHold",
						Key:      []string{"id"},
						Type:     lamassu.TypeBoolean,
						Relation: "key",
					},
					{
						Name:     "orgAncestors",
						Key:      []string{"orgId"},
						Type:     lamassu.TypeStringSet,
						Relation: "key",
					},
				},
				Views: map[string]lamassu.ViewInput{
					"envelope": {
						Columns: []string{"id", "title", "folderId", "workspaceId", "orgId", "createdBy", "createdAt"},
						Allow: []lamassu.Rule{
							{Name: "author", Condition: lamassu.Eq(lamassu.Col("createdBy"), lamassu.Subject())},
							{Name: "member", Condition: lamassu.In(lamassu.Col("workspaceId"), lamassu.Fact("memberWorkspaces")), Reason: "not-a-member"},
							{Name: "shared", Condition: lamassu.And(
								lamassu.Not(lamassu.IsNull(lamassu.Fact("share"))),
								lamassu.In(lamassu.Literal("envelope"), lamassu.FactField("share", "views")),
								lamassu.Or(
									lamassu.IsNull(lamassu.FactField("share", "expiresAt")),
									lamassu.Gt(lamassu.FactField("share", "expiresAt"), lamassu.Now()),
								),
							)},
							{Name: "inVisibleFolder", Condition: lamassu.Visible("folder.envelope", "folderId")},
						},
						Deny: []lamassu.Rule{
							{Name: "suspended", Condition: lamassu.Is(lamassu.Fact("suspended")), Reason: "suspended"},
						},
						Boundary: []lamassu.Rule{
							{Name: "author", Condition: lamassu.Eq(lamassu.Col("createdBy"), lamassu.Subject())},
							{Name: "member", Condition: lamassu.In(lamassu.Col("workspaceId"), lamassu.Fact("memberWorkspaces"))},
							{Name: "orgMember", Condition: lamassu.Intersects(lamassu.Fact("orgAncestors"), lamassu.Fact("adminOrgs"))},
						},
					},
					"body": {
						Columns: []string{"id", "body"},
						Allow: []lamassu.Rule{
							{Name: "author", Condition: lamassu.Eq(lamassu.Col("createdBy"), lamassu.Subject())},
							{Name: "member", Condition: lamassu.In(lamassu.Col("workspaceId"), lamassu.Fact("memberWorkspaces"))},
							{Name: "orgAdmin", Condition: lamassu.Intersects(lamassu.Fact("orgAncestors"), lamassu.Fact("adminOrgs"))},
							{Name: "shared", Condition: lamassu.And(
								lamassu.Not(lamassu.IsNull(lamassu.Fact("share"))),
								lamassu.In(lamassu.Literal("body"), lamassu.FactField("share", "views")),
								lamassu.Or(
									lamassu.IsNull(lamassu.FactField("share", "expiresAt")),
									lamassu.Gt(lamassu.FactField("share", "expiresAt"), lamassu.Now()),
								),
							)},
						},
						Deny: []lamassu.Rule{
							{Name: "legalHold", Condition: lamassu.Is(lamassu.Fact("legalHold")), Reason: "legal-hold"},
							{Name: "suspended", Condition: lamassu.Is(lamassu.Fact("suspended")), Reason: "suspended"},
						},
						Boundary: []lamassu.Rule{
							{Name: "author", Condition: lamassu.Eq(lamassu.Col("createdBy"), lamassu.Subject())},
							{Name: "member", Condition: lamassu.In(lamassu.Col("workspaceId"), lamassu.Fact("memberWorkspaces"))},
						},
					},
				},
				Writes: &lamassu.WritesInput{
					Target: "envelope",
					References: map[string]lamassu.RuleSetInput{
						"folderId": {
							Allow: []lamassu.Rule{
								{Name: "seesFolder", Condition: lamassu.Or(
									lamassu.IsNull(lamassu.Col("folderId")),
									lamassu.Visible("folder.envelope", "folderId"),
								)},
							},
						},
					},
					Groups: map[string]lamassu.Group{
						"content": lamassu.RuleGroup{
							Columns: []string{"title", "body", "archivedAt"},
							Rules: lamassu.RuleSetInput{
								Allow: []lamassu.Rule{
									{Name: "author", Condition: lamassu.Eq(lamassu.Col("createdBy"), lamassu.Subject())},
									{Name: "member", Condition: lamassu.In(lamassu.Col("workspaceId"), lamassu.Fact("memberWorkspaces")), Reason: "not-a-member"},
								},
								Deny: []lamassu.Rule{
									{Name: "archived", Condition: lamassu.Eq(lamassu.Col("status"), lamassu.Literal("archived")), Reason: "archived"},
								},
							},
						},
						"placement": lamassu.MoveGroup{
							Columns: []string{"folderId"},
							Leave: lamassu.RuleSetInput{
								Allow: []lamassu.Rule{
									{Name: "seesFolder", Condition: lamassu.Or(
										lamassu.IsNull(lamassu.Col("folderId")),
										lamassu.Visible("folder.envelope", "folderId"),
									)},
								},
							},
							Enter: lamassu.RuleSetInput{
								Allow: []lamassu.Rule{
									{Name: "member", Condition: lamassu.In(lamassu.Col("workspaceId"), lamassu.Fact("memberWorkspaces")), Reason: "not-a-member"},
								},
							},
						},
						"status": lamassu.TransitionGroup[string]{
							Columns: []string{"status"},
							Transitions: []lamassu.Transition[string]{
								{
									From: "draft",
									To:   "published",
									Rules: lamassu.RuleSetInput{
										Allow: []lamassu.Rule{
											{Name: "author", Condition: lamassu.Eq(lamassu.Col("createdBy"), lamassu.Subject())},
											{Name: "orgAdmin", Condition: lamassu.Intersects(lamassu.Fact("orgAncestors"), lamassu.Fact("adminOrgs"))},
										},
									},
								},
								{
									From: "published",
									To:   "archived",
									Rules: lamassu.RuleSetInput{
										Allow: []lamassu.Rule{
											{Name: "author", Condition: lamassu.Eq(lamassu.Col("createdBy"), lamassu.Subject())},
											{Name: "orgAdmin", Condition: lamassu.Intersects(lamassu.Fact("orgAncestors"), lamassu.Fact("adminOrgs"))},
										},
									},
								},
								{
									From: "published",
									To:   "draft",
									Rules: lamassu.RuleSetInput{
										Allow: []lamassu.Rule{
											{Name: "author", Condition: lamassu.Eq(lamassu.Col("createdBy"), lamassu.Subject())},
										},
									},
								},
							},
						},
					},
					Create: lamassu.CreateInput{
						Rules: lamassu.RuleSetInput{
							Allow: []lamassu.Rule{
								{Name: "member", Condition: lamassu.In(lamassu.Col("workspaceId"), lamassu.Fact("memberWorkspaces")), Reason: "not-a-member"},
							},
							Deny: []lamassu.Rule{
								{Name: "asSomeoneElse", Condition: lamassu.Ne(lamassu.Col("createdBy"), lamassu.Subject())},
								{Name: "notDraft", Condition: lamassu.Ne(lamassu.Col("status"), lamassu.Literal("draft"))},
							},
						},
						After: lamassu.KeepsVisible("envelope"),
					},
					Update: lamassu.RuleSetInput{
						Allow: []lamassu.Rule{
							{Name: "author", Condition: lamassu.Eq(lamassu.Col("createdBy"), lamassu.Subject())},
							{Name: "member", Condition: lamassu.In(lamassu.Col("workspaceId"), lamassu.Fact("memberWorkspaces")), Reason: "not-a-member"},
							{Name: "orgAdmin", Condition: lamassu.Intersects(lamassu.Fact("orgAncestors"), lamassu.Fact("adminOrgs"))},
						},
						Deny: []lamassu.Rule{
							{Name: "legalHold", Condition: lamassu.Is(lamassu.Fact("legalHold")), Reason: "legal-hold"},
							{Name: "suspended", Condition: lamassu.Is(lamassu.Fact("suspended")), Reason: "suspended"},
						},
					},
					Delete: lamassu.RuleSetInput{
						Allow: []lamassu.Rule{
							{Name: "author", Condition: lamassu.Eq(lamassu.Col("createdBy"), lamassu.Subject())},
						},
						Deny: []lamassu.Rule{
							{Name: "legalHold", Condition: lamassu.Is(lamassu.Fact("legalHold")), Reason: "legal-hold"},
						},
					},
					Ops: map[string]lamassu.OpInput{
						"edit": {
							Groups: []string{"content"},
							After:  lamassu.KeepsVisible("envelope"),
						},
						"publish": {
							Groups: []string{"status"},
							After:  lamassu.KeepsVisible("envelope"),
						},
						"move": {
							Groups: []string{"placement"},
							After:  lamassu.KeepsVisible("envelope"),
						},
						"handOff": {
							Groups: []string{"placement"},
							After:  lamassu.MayLoseVisibility("filing it where the writer may not see it"),
						},
					},
				},
			},
			"share": {
				Key:       []string{"documentId", "grantee"},
				Columns:   map[string]lamassu.ValueType{"documentId": "string", "grantee": "string", "grants": "set<string>", "expiresAt": "timestamp?", "grantedBy": "string"},
				Immutable: []string{"grantedBy"},
				Views: map[string]lamassu.ViewInput{
					"entry": {
						Columns: []string{"documentId", "grantee", "grants", "expiresAt", "grantedBy"},
						Allow: []lamassu.Rule{
							{Name: "granter", Condition: lamassu.Eq(lamassu.Col("grantedBy"), lamassu.Subject())},
							{Name: "grantee", Condition: lamassu.Eq(lamassu.Col("grantee"), lamassu.Subject())},
						},
					},
				},
				Writes: &lamassu.WritesInput{
					Target: "entry",
					References: map[string]lamassu.RuleSetInput{
						"documentId": {
							Allow: []lamassu.Rule{
								{Name: "ceiling", Condition: lamassu.And(
									lamassu.Visible("document.envelope", "documentId"),
									lamassu.Or(
										lamassu.Not(lamassu.In(lamassu.Literal("body"), lamassu.Col("grants"))),
										lamassu.Visible("document.body", "documentId"),
									),
								), Reason: "beyond-your-access"},
							},
						},
					},
					Groups: map[string]lamassu.Group{
						"access": lamassu.RuleGroup{
							Columns: []string{"grants", "expiresAt"},
							Rules: lamassu.RuleSetInput{
								Allow: []lamassu.Rule{
									{Name: "granter", Condition: lamassu.Eq(lamassu.Col("grantedBy"), lamassu.Subject())},
								},
								Deny: []lamassu.Rule{
									{Name: "ceiling", Condition: lamassu.Not(lamassu.And(
										lamassu.Visible("document.envelope", "documentId"),
										lamassu.Or(
											lamassu.Not(lamassu.In(lamassu.Literal("body"), lamassu.After("grants"))),
											lamassu.Visible("document.body", "documentId"),
										),
									)), Reason: "beyond-your-access"},
								},
							},
						},
					},
					Create: lamassu.CreateInput{
						Rules: lamassu.RuleSetInput{
							Allow: []lamassu.Rule{
								{Name: "anyone", Condition: lamassu.Constant(true)},
							},
							Deny: []lamassu.Rule{
								{Name: "asSomeoneElse", Condition: lamassu.Ne(lamassu.Col("grantedBy"), lamassu.Subject())},
							},
						},
						After: lamassu.MayLoseVisibility("a granter needn't see the share they make"),
					},
					Update: lamassu.RuleSetInput{
						Allow: []lamassu.Rule{
							{Name: "anyone", Condition: lamassu.Constant(true)},
						},
					},
					Delete: lamassu.RuleSetInput{
						Allow: []lamassu.Rule{
							{Name: "granter", Condition: lamassu.Eq(lamassu.Col("grantedBy"), lamassu.Subject())},
						},
					},
					Ops: map[string]lamassu.OpInput{
						"regrant": {
							Groups: []string{"access"},
							After:  lamassu.KeepsVisible("entry"),
						},
					},
					Upsert: &lamassu.UpsertInput{ScopedBy: "documentId"},
				},
			},
		},
	})
}

//nolint:exhaustruct_v5 // A vector written out whole, repeating what the vectors repeat, and leaving out what it leaves out
func codePolicy() map[string]any {
	return lamassu.BuildPolicy(lamassu.PolicyInput{
		Subject: "string",
		Facts: []lamassu.FactInput{
			{Name: "vip", Type: lamassu.TypeBoolean},
		},
		Resources: map[string]lamassu.ResourceInput{
			"ticket": {
				Key:       []string{"id"},
				Columns:   map[string]lamassu.ValueType{"id": "string", "number": "integer", "size": "integer?"},
				Immutable: []string{"id", "number"},
				Code: []lamassu.CodeInput{
					{Name: "numberEven", Columns: []string{"number"}, Facts: []string{}},
					{Name: "sizeEven", Columns: []string{"size"}, Facts: []string{}},
					{Name: "boom", Columns: []string{}, Facts: []string{}},
					{Name: "isVip", Columns: []string{}, Facts: []string{"vip"}},
				},
				Views: map[string]lamassu.ViewInput{
					"summary": {
						Columns: []string{"id", "size"},
						Allow: []lamassu.Rule{
							{Name: "evenTicket", Condition: lamassu.UnsafeCode("numberEven")},
						},
						Deny: []lamassu.Rule{
							{Name: "oddSize", Condition: lamassu.Not(lamassu.UnsafeCode("sizeEven"))},
						},
					},
					"risky": {
						Columns: []string{"id"},
						Allow: []lamassu.Rule{
							{Name: "explodes", Condition: lamassu.UnsafeCode("boom")},
						},
						Deny: []lamassu.Rule{
							{Name: "oddSize", Condition: lamassu.Not(lamassu.UnsafeCode("sizeEven"))},
						},
					},
					"vipOnly": {
						Columns: []string{"id"},
						Allow: []lamassu.Rule{
							{Name: "forVip", Condition: lamassu.UnsafeCode("isVip")},
						},
					},
				},
			},
			"comment": {
				Key:     []string{"id"},
				Columns: map[string]lamassu.ValueType{"id": "string", "ticketId": "string"},
				Views: map[string]lamassu.ViewInput{
					"text": {
						Columns: []string{"id"},
						Allow: []lamassu.Rule{
							{Name: "onTicket", Condition: lamassu.Visible("ticket.summary", "ticketId")},
						},
					},
				},
			},
		},
	})
}

//nolint:exhaustruct_v5,funlen // A vector written out whole, repeating what the vectors repeat, and leaving out what it leaves out
func relationsPolicy() map[string]any {
	return lamassu.BuildPolicy(lamassu.PolicyInput{
		Subject: "integer",
		Facts: []lamassu.FactInput{
			{Name: "kinds", Type: lamassu.TypeStringSet},
		},
		Resources: map[string]lamassu.ResourceInput{
			"org": {
				Key:     []string{"id"},
				Columns: map[string]lamassu.ValueType{"id": "integer", "open": "boolean"},
				Views: map[string]lamassu.ViewInput{
					"main": {
						Columns: []string{"id"},
						Allow: []lamassu.Rule{
							{Name: "open", Condition: lamassu.Is(lamassu.Col("open"))},
						},
					},
				},
			},
			"doc": {
				Key:     []string{"id"},
				Columns: map[string]lamassu.ValueType{"id": "integer", "orgId": "integer?", "ownerId": "integer", "kind": "string?"},
				Facts: []lamassu.RowFactInput{
					{
						Name:     "orgAncestors",
						Key:      []string{"orgId"},
						Type:     lamassu.TypeIntegerSet,
						Relation: "key",
					},
					{
						Name:     "grant",
						Key:      []string{"id"},
						Type:     lamassu.RecordType{Fields: map[string]lamassu.ValueType{"until": lamassu.TypeTimestamp.Nullable()}, Nullable: true},
						Relation: "keyAndSubject",
					},
					{
						Name:     "held",
						Key:      []string{"orgId"},
						Type:     lamassu.TypeBoolean,
						Relation: "key",
					},
					{
						Name: "score",
						Key:  []string{"id"},
						Type: lamassu.TypeInteger,
					},
				},
				Views: map[string]lamassu.ViewInput{
					"main": {
						Columns: []string{"id", "kind"},
						Allow: []lamassu.Rule{
							{Name: "owner", Condition: lamassu.Eq(lamassu.Col("ownerId"), lamassu.Subject())},
							{Name: "kind", Condition: lamassu.In(lamassu.Col("kind"), lamassu.Fact("kinds"))},
							{Name: "inOrg", Condition: lamassu.In(lamassu.Literal(1), lamassu.Fact("orgAncestors"))},
							{Name: "granted", Condition: lamassu.And(
								lamassu.Not(lamassu.IsNull(lamassu.Fact("grant"))),
								lamassu.Or(
									lamassu.IsNull(lamassu.FactField("grant", "until")),
									lamassu.Gt(lamassu.FactField("grant", "until"), lamassu.Now()),
								),
							)},
							{Name: "openOrg", Condition: lamassu.Visible("org.main", "orgId")},
						},
						Deny: []lamassu.Rule{
							{Name: "held", Condition: lamassu.Is(lamassu.Fact("held"))},
						},
						Boundary: []lamassu.Rule{
							{Name: "owner", Condition: lamassu.Eq(lamassu.Col("ownerId"), lamassu.Subject())},
							{Name: "scored", Condition: lamassu.Gt(lamassu.Fact("score"), lamassu.Literal(5))},
						},
					},
				},
			},
			"file": {
				Key:     []string{"id"},
				Columns: map[string]lamassu.ValueType{"id": "integer"},
				Facts: []lamassu.RowFactInput{
					{
						Name:     "locked",
						Key:      []string{"id"},
						Type:     lamassu.TypeBoolean,
						Relation: "key",
					},
					{
						Name:     "lockedByMe",
						Key:      []string{"id"},
						Type:     lamassu.TypeBoolean,
						Relation: "keyAndSubject",
					},
				},
				Views: map[string]lamassu.ViewInput{
					"writable": {
						Columns: []string{"id"},
						Allow: []lamassu.Rule{
							{Name: "anyone", Condition: lamassu.Constant(true)},
						},
						Deny: []lamassu.Rule{
							{Name: "locks", Condition: lamassu.Ne(lamassu.Fact("locked"), lamassu.Fact("lockedByMe"))},
						},
					},
					"released": {
						Columns: []string{"id"},
						Allow: []lamassu.Rule{
							{Name: "anyone", Condition: lamassu.Constant(true)},
						},
						Deny: []lamassu.Rule{
							{Name: "locks", Condition: lamassu.Eq(lamassu.Fact("locked"), lamassu.Fact("lockedByMe"))},
						},
					},
				},
			},
		},
	})
}
