package lamassu

import (
	"slices"
	"strconv"
	"strings"
)

// The analyzer: checks a document of the right shape means something (SPEC.md section 3, stage 2), and computes every
// derivation of section 5 once.

type compiledView struct {
	resource string
	name     string
	id       string
	columns  []string
	allow    []*compiledRule
	deny     []*compiledRule
	boundary []*compiledRule
}

// inPlay are the view's deny rules and the given rules in play: allow, boundary or none.
func (v *compiledView) inPlay(play play) []*compiledRule {
	if play == playAllow {
		return v.allow
	}

	if play == playBoundary {
		return v.boundary
	}

	return nil
}

// resourceDraft is a resource whose declarations are checked, before its rules compile.
type resourceDraft struct {
	immutable map[string]bool
	rowFacts  map[string]*factDoc
	code      map[string]*codeDoc
}

type compiledResource struct {
	name        string
	doc         *resourceDoc
	key         []string
	columns     map[string]*valueType
	columnNames []string
	// index is each column's position in columnNames, which rules read a column by.
	index map[string]int
	// all is the layout of every column, in code-unit order: a write checks a row whole, and reports the first column
	// at fault in this order. keyOnly is the key's.
	all       *layout
	keyOnly   *layout
	immutable map[string]bool
	rowFacts  map[string]*factDoc
	code      map[string]*compiledCode
	// tiers are the resource's: tier i loads tiers[i-1].
	tiers     []*tierEntry
	views     map[string]*compiledView
	viewNames []string
	writes    *compiledWrites
}

type requiredSources struct {
	viewerFacts []string
	rowFacts    map[string][]string
	loaders     []string
}

// analyzer holds what is collected across resources.
type analyzer struct {
	doc             *policyDoc
	implementations CodeRules
	viewerFacts     map[string]*valueType
	requiredViewer  map[string]bool
	requiredRow     map[string]map[string]bool
	requiredLoaders map[string]bool
	edges           map[string][]string
	edgeOrder       []string
}

func checkNames(names []string, path string) error {
	for index, name := range names {
		if slices.Contains(names[:index], name) {
			return meaningError(path+"/"+strconv.Itoa(index)+"/name", "%q is declared twice", name)
		}
	}

	return nil
}

func factNames(facts []factDoc) []string {
	names := make([]string, len(facts))
	for index, fact := range facts {
		names[index] = fact.name
	}

	return names
}

func ruleNames(rules []ruleDoc) []string {
	names := make([]string, len(rules))
	for index, rule := range rules {
		names[index] = rule.name
	}

	return names
}

// draft checks the parts of a resource that rules don't touch: its key, columns, facts, code declarations and
// views' columns and rule names (SPEC.md section 3, steps 1 to 6).
func (a *analyzer) draft(name string, doc *resourceDoc) (*resourceDraft, error) {
	path := "/resources/" + name

	if _, ok := doc.columns["views"]; ok {
		return nil, meaningError(path+"/columns/views", `the column name "views" is reserved for the optional views`)
	}

	if err := checkKey(name, doc); err != nil {
		return nil, err
	}

	for index, column := range doc.immutable {
		if _, ok := doc.columns[column]; !ok {
			return nil, meaningError(path+"/immutable/"+strconv.Itoa(index), "%s has no column %q", name, column)
		}
	}

	draft := &resourceDraft{immutable: map[string]bool{}, rowFacts: map[string]*factDoc{}, code: map[string]*codeDoc{}}
	for _, column := range slices.Concat(doc.key, doc.immutable) {
		draft.immutable[column] = true
	}

	if err := a.draftFacts(name, doc, draft); err != nil {
		return nil, err
	}

	if err := a.draftCode(name, doc, draft); err != nil {
		return nil, err
	}

	return draft, draftViews(name, doc)
}

func checkKey(name string, doc *resourceDoc) error {
	for index, key := range doc.key {
		pointer := "/resources/" + name + "/key/" + strconv.Itoa(index)

		typ, ok := doc.columns[key]
		if !ok {
			return meaningError(pointer, "%s has no column %q", name, key)
		}

		if typ.kind != scalarType || typ.nullable {
			return meaningError(pointer, "key column %s must be a scalar that isn't nullable", key)
		}
	}

	return nil
}

func (a *analyzer) draftFacts(name string, doc *resourceDoc, draft *resourceDraft) error {
	path := "/resources/" + name + "/facts"
	if err := checkNames(factNames(doc.facts), path); err != nil {
		return err
	}

	for index := range doc.facts {
		fact := &doc.facts[index]
		pointer := path + "/" + strconv.Itoa(index)

		if _, ok := a.viewerFacts[fact.name]; ok {
			return meaningError(pointer+"/name", "fact %q has the name of a viewer fact", fact.name)
		}

		for keyIndex, key := range fact.key {
			keyAt := pointer + "/key/" + strconv.Itoa(keyIndex)

			typ, ok := doc.columns[key]
			if !ok {
				return meaningError(keyAt, "%s has no column %q", name, key)
			}

			if typ.kind != scalarType {
				return meaningError(keyAt, "a fact's key columns must be scalars, and %s is a set", key)
			}
		}

		if fact.relation != "" && !fact.typ.relational() {
			return meaningError(pointer+"/relation", "a relational fact is a set that isn't nullable, a nullable record, "+
				"or a boolean that isn't nullable, not %s", fact.typ.name())
		}

		draft.rowFacts[fact.name] = fact
	}

	return nil
}

func (a *analyzer) draftCode(name string, doc *resourceDoc, draft *resourceDraft) error {
	path := "/resources/" + name + "/code"

	names := make([]string, len(doc.code))
	for index, code := range doc.code {
		names[index] = code.name
	}

	if err := checkNames(names, path); err != nil {
		return err
	}

	for index := range doc.code {
		code := &doc.code[index]
		pointer := path + "/" + strconv.Itoa(index)

		for columnIndex, column := range code.columns {
			if _, ok := doc.columns[column]; !ok {
				return meaningError(pointer+"/columns/"+strconv.Itoa(columnIndex), "%s has no column %q", name, column)
			}
		}

		for factIndex, fact := range code.facts {
			_, viewer := a.viewerFacts[fact]
			if _, row := draft.rowFacts[fact]; !viewer && !row {
				return meaningError(pointer+"/facts/"+strconv.Itoa(factIndex), "%s has no fact %q", name, fact)
			}
		}

		draft.code[code.name] = code
	}

	return nil
}

func draftViews(name string, doc *resourceDoc) error {
	for _, viewName := range sortedKeys(doc.views) {
		view := doc.views[viewName]
		pointer := "/resources/" + name + "/views/" + viewName

		for index, column := range view.columns {
			if _, ok := doc.columns[column]; !ok {
				return meaningError(pointer+"/columns/"+strconv.Itoa(index), "%s has no column %q", name, column)
			}
		}

		for _, key := range doc.key {
			if !slices.Contains(view.columns, key) {
				return meaningError(pointer+"/columns", "must include the key column %s", key)
			}
		}

		// Deny rules first, as every walk over a view's rules goes
		for _, list := range []struct {
			kind  string
			rules []ruleDoc
		}{{keyDeny, view.deny}, {keyAllow, view.allow}, {keyBoundary, view.boundary}} {
			if err := checkNames(ruleNames(list.rules), pointer+"/"+list.kind); err != nil {
				return err
			}
		}
	}

	return nil
}

// checkImplementations checks no implementation is given for a code rule its resource doesn't declare, including
// for a resource the policy doesn't have (SPEC.md section 3).
func (a *analyzer) checkImplementations(drafts map[string]*resourceDraft) error {
	for _, resource := range sortedKeys(a.implementations) {
		for _, name := range sortedKeys(a.implementations[resource]) {
			if a.implementations[resource][name] == nil {
				continue // A nil function is not given
			}

			if draft, ok := drafts[resource]; !ok || draft.code[name] == nil {
				return meaningError("/resources/"+resource+"/code", "an implementation is given for undeclared code "+
					"rule %q", name)
			}
		}
	}

	return nil
}

// viewSites lists a resource's view rules, in the order every walk goes: views by name, each view's deny rules, then
// allow rules, then boundary rules.
func viewSites(name string, doc *resourceDoc) []*ruleSite {
	var sites []*ruleSite

	for _, viewName := range sortedKeys(doc.views) {
		view := doc.views[viewName]
		pointer := "/resources/" + name + "/views/" + viewName

		sites = appendSites(sites, RuleDeny, view.deny, pointer+"/deny", false)
		sites = appendSites(sites, RuleAllow, view.allow, pointer+"/allow", false)
		sites = appendSites(sites, RuleBoundary, view.boundary, pointer+"/boundary", false)
	}

	return sites
}

func appendSites(sites []*ruleSite, kind RuleKind, rules []ruleDoc, path string, isChange bool) []*ruleSite {
	for index := range rules {
		sites = append(sites, &ruleSite{
			kind: kind, rule: &rules[index], path: path + "/" + strconv.Itoa(index),
			isChange: isChange,
		})
	}

	return sites
}

// collected is what a list of rules reads.
type collected struct {
	referenced     refs
	denyReferenced refs
	siteRefs       []refs
}

func (s *resourceScope) collectSites(sites []*ruleSite) (*collected, error) {
	out := &collected{referenced: refs{}, denyReferenced: refs{}, siteRefs: make([]refs, len(sites))}

	for index, site := range sites {
		reads := refs{}
		if err := s.collect(site.rule.condition, site.path+"/condition", reads, site.isChange); err != nil {
			return nil, err
		}

		out.siteRefs[index] = reads

		for ref, condition := range reads {
			out.referenced[ref] = condition
			if site.kind == RuleDeny {
				out.denyReferenced[ref] = condition
			}
		}
	}

	return out, nil
}

// buildTiers orders what rules read into tiers (SPEC.md section 5): viewer facts in the policy's order, row facts in
// the resource's, then delegations by name; within each, what no deny rule reads first.
func (s *resourceScope) buildTiers(referenced, denyReferenced refs) []*tierEntry {
	var viewer, row, visible []*tierEntry

	for _, fact := range s.doc.facts {
		if _, ok := referenced[fact.name]; ok {
			viewer = append(viewer, &tierEntry{
				kind: TierViewer, name: fact.name, readByDeny: false, typ: fact.typ, key: nil, relation: "",
				resource: "", view: "", via: nil, self: false,
			})
		}
	}

	for _, fact := range s.resource.facts {
		if _, ok := referenced[fact.name]; ok {
			row = append(row, &tierEntry{
				kind: TierRow, name: fact.name, readByDeny: false, typ: fact.typ, key: fact.key,
				relation: fact.relation, resource: "", view: "", via: nil, self: false,
			})
		}
	}

	for _, ref := range sortedKeys(referenced) {
		if condition := referenced[ref]; condition != nil {
			resource, view, _ := strings.Cut(condition.view, ".")
			// A via names as many columns as the target's key
			self := resource == s.name && slices.Equal(condition.via, s.resource.key)
			visible = append(visible, &tierEntry{
				kind: TierVisible, name: ref, readByDeny: false, typ: nil, key: nil, relation: "",
				resource: resource, view: view, via: condition.via, self: self,
			})
		}
	}

	allowFirst := func(entries []*tierEntry) []*tierEntry {
		var first, last []*tierEntry

		for _, entry := range entries {
			_, entry.readByDeny = denyReferenced[entry.name]
			if entry.readByDeny {
				last = append(last, entry)
			} else {
				first = append(first, entry)
			}
		}

		return slices.Concat(first, last)
	}

	return slices.Concat(allowFirst(viewer), allowFirst(row), allowFirst(visible))
}

// checkImplemented checks each code rule a resource declares has an implementation (SPEC.md section 3).
func (a *analyzer) checkImplemented(name string, doc *resourceDoc) error {
	for index, code := range doc.code {
		if a.implementations[name][code.name] == nil {
			return meaningError("/resources/"+name+"/code/"+strconv.Itoa(index), "no implementation is given for code "+
				"rule %q", code.name)
		}
	}

	return nil
}

// compileCode compiles a resource's code rules against a tier list, each declared fact with its tier there.
func (a *analyzer) compileCode(resource *compiledResource, tierOf map[string]int) map[string]*compiledCode {
	code := map[string]*compiledCode{}

	for _, codeDoc := range resource.doc.code {
		facts := make([]codeFact, len(codeDoc.facts))
		for index, fact := range codeDoc.facts {
			facts[index] = codeFact{name: fact, tier: tierOf[fact]}
		}

		code[codeDoc.name] = &compiledCode{
			resource: resource.name, name: codeDoc.name, columns: codeDoc.columns, facts: facts,
			implementation: a.implementations[resource.name][codeDoc.name],
		}
	}

	return code
}

func tierNumbers(tiers []*tierEntry) map[string]int {
	tierOf := map[string]int{}
	for index, entry := range tiers {
		tierOf[entry.name] = index + 1
	}

	return tierOf
}

// requireSources records what a deny rule reads as a source every gate must be given (SPEC.md section 5).
func (a *analyzer) requireSources(resource string, rule *compiledRule, tiers []*tierEntry) {
	for _, tier := range rule.tiers {
		entry := tiers[tier-1]

		switch {
		case entry.kind == TierViewer:
			a.requiredViewer[entry.name] = true
		case entry.kind == TierRow:
			if a.requiredRow[resource] == nil {
				a.requiredRow[resource] = map[string]bool{}
			}

			a.requiredRow[resource][entry.name] = true
		case !entry.self:
			a.requiredLoaders[entry.resource] = true
		}
	}
}

// targetsOf lists the views a rule delegates to, in tier order.
func targetsOf(rule *compiledRule, tiers []*tierEntry) []string {
	var targets []string

	for _, tier := range rule.tiers {
		if entry := tiers[tier-1]; entry.kind == TierVisible {
			targets = append(targets, entry.viewID())
		}
	}

	return targets
}

// compileResource compiles one resource's rules, views and writes.
func (a *analyzer) compileResource(name string, draft *resourceDraft) (*compiledResource, error) {
	doc := a.doc.resources[name]
	scope := &resourceScope{doc: a.doc, viewerFacts: a.viewerFacts, name: name, resource: doc, draft: draft}
	sites := viewSites(name, doc)

	reads, err := scope.collectSites(sites)
	if err != nil {
		return nil, err
	}

	if err := a.checkImplemented(name, doc); err != nil {
		return nil, err
	}

	tiers := scope.buildTiers(reads.referenced, reads.denyReferenced)
	resource := &compiledResource{
		name: name, doc: doc, key: doc.key, columns: doc.columns, columnNames: sortedKeys(doc.columns), index: nil,
		all: nil, keyOnly: nil, immutable: draft.immutable, rowFacts: draft.rowFacts, code: nil, tiers: tiers,
		views: map[string]*compiledView{}, viewNames: sortedKeys(doc.views), writes: nil,
	}

	resource.index = make(map[string]int, len(resource.columnNames))
	for index, column := range resource.columnNames {
		resource.index[column] = index
	}

	resource.all, resource.keyOnly = newLayout(resource, resource.columnNames), newLayout(resource, resource.key)
	tierOf := tierNumbers(tiers)
	resource.code = a.compileCode(resource, tierOf)
	compiler := &ruleCompiler{scope: scope, index: resource.index, tiers: tiers, tierOf: tierOf, code: resource.code}

	rules := make([]*compiledRule, len(sites))
	for index, site := range sites {
		if rules[index], err = compiler.compile(site, reads.siteRefs[index]); err != nil {
			return nil, err
		}
	}

	a.compileViews(resource, rules)

	if doc.writes != nil {
		resource.writes, err = a.compileWrites(scope, resource, reads.referenced)
	}

	return resource, err
}

func (a *analyzer) compileViews(resource *compiledResource, rules []*compiledRule) {
	for _, viewName := range resource.viewNames {
		viewID := resource.name + "." + viewName
		view := &compiledView{
			resource: resource.name, name: viewName, id: viewID,
			columns: resource.doc.views[viewName].columns, allow: nil, deny: nil, boundary: nil,
		}
		prefix := "/resources/" + resource.name + "/views/" + viewName + "/"

		for _, rule := range rules {
			if !strings.HasPrefix(rule.path, prefix) {
				continue
			}

			switch rule.kind {
			case RuleDeny:
				view.deny = append(view.deny, rule)
			case RuleAllow:
				view.allow = append(view.allow, rule)
			case RuleBoundary:
				view.boundary = append(view.boundary, rule)
			}
		}

		resource.views[viewName] = view
		edges := newOrderedSet()

		for _, rule := range slices.Concat(view.deny, view.allow, view.boundary) {
			for _, target := range targetsOf(rule, resource.tiers) {
				edges.add(target)
			}
		}

		a.edges[viewID] = edges.items
		a.edgeOrder = append(a.edgeOrder, viewID)

		for _, rule := range view.deny {
			a.requireSources(resource.name, rule, resource.tiers)
		}
	}
}

// checkDelegations checks the delegation graph is acyclic (SPEC.md section 3), and returns its depth and edges.
func (a *analyzer) checkDelegations() (int, []Delegation, error) {
	depths := map[string]int{}

	var visiting []string

	var visit func(node string) (int, error)

	visit = func(node string) (int, error) {
		if depth, ok := depths[node]; ok {
			return depth, nil
		}

		if slices.Contains(visiting, node) {
			resource, view, _ := strings.Cut(node, ".")

			return 0, meaningError("/resources/"+resource+"/views/"+view, "delegates in a cycle through %s",
				strings.Join(append(visiting, node), " -> "))
		}

		visiting = append(visiting, node)
		longest := 0

		for _, next := range a.edges[node] {
			depth, err := visit(next)
			if err != nil {
				return 0, err
			}

			longest = max(longest, depth+1)
		}

		visiting = visiting[:len(visiting)-1]
		depths[node] = longest

		return longest, nil
	}

	longest := 0
	edges := []Delegation{}

	for _, node := range a.edgeOrder {
		depth, err := visit(node)
		if err != nil {
			return 0, nil, err
		}

		longest = max(longest, depth)

		for _, target := range a.edges[node] {
			edges = append(edges, Delegation{From: node, To: target})
		}
	}

	return longest, edges, nil
}

func (a *analyzer) required() requiredSources {
	out := requiredSources{viewerFacts: []string{}, rowFacts: map[string][]string{}, loaders: []string{}}

	for _, fact := range a.doc.facts {
		if a.requiredViewer[fact.name] {
			out.viewerFacts = append(out.viewerFacts, fact.name)
		}
	}

	for resource, facts := range a.requiredRow {
		for _, fact := range a.doc.resources[resource].facts {
			if facts[fact.name] {
				out.rowFacts[resource] = append(out.rowFacts[resource], fact.name)
			}
		}
	}

	out.loaders = sortedKeys(a.requiredLoaders)

	return out
}

// analyze checks a document that passed the shape check means something, and compiles it.
func analyze(doc *policyDoc, implementations CodeRules) (*Policy, error) {
	checker := &analyzer{
		doc: doc, implementations: implementations, viewerFacts: map[string]*valueType{},
		requiredViewer: map[string]bool{}, requiredRow: map[string]map[string]bool{},
		requiredLoaders: map[string]bool{}, edges: map[string][]string{}, edgeOrder: nil,
	}

	if err := checkNames(factNames(doc.facts), "/facts"); err != nil {
		return nil, err
	}

	for _, fact := range doc.facts {
		checker.viewerFacts[fact.name] = fact.typ
	}

	resourceNames := sortedKeys(doc.resources)
	drafts := map[string]*resourceDraft{}

	for _, name := range resourceNames {
		draft, err := checker.draft(name, doc.resources[name])
		if err != nil {
			return nil, err
		}

		drafts[name] = draft
	}

	if err := checker.checkImplementations(drafts); err != nil {
		return nil, err
	}

	policy := &Policy{
		doc: doc, viewerFacts: checker.viewerFacts, resources: map[string]*compiledResource{}, resourceNames: resourceNames,
		required: requiredSources{viewerFacts: nil, rowFacts: nil, loaders: nil}, delegations: nil, depth: 0,
	}

	for _, name := range resourceNames {
		resource, err := checker.compileResource(name, drafts[name])
		if err != nil {
			return nil, err
		}

		policy.resources[name] = resource
	}

	depth, delegations, err := checker.checkDelegations()
	if err != nil {
		return nil, err
	}

	policy.depth, policy.delegations, policy.required = depth, delegations, checker.required()

	return policy, nil
}
