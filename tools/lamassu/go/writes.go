package lamassu

import (
	"slices"
	"strconv"
)

// The checking and compiling of a resource's writes (SPEC.md section 14.1).

type compiledRuleSet struct {
	allow []*compiledRule
	deny  []*compiledRule
}

// compiledGroup is a group of columns an update changes together, and the rules it runs: its rules, a rule set per
// transition (by the id of its from and to, as idOf writes them), or leave and enter.
type compiledGroup struct {
	name    string
	kind    groupKind
	columns []string
	rules   *compiledRuleSet
	pairs   map[string]*compiledRuleSet
	leave   *compiledRuleSet
	enter   *compiledRuleSet
}

type compiledOp struct {
	name    string
	id      string
	columns []string
	// views are those deciding it may read: its target, its after view, then those its rules delegate to.
	views []string
	// groups are a named op's, by name; keepsVisible is the view the writer must still read after it, or nil.
	groups       []*compiledGroup
	keepsVisible *compiledView
	// mayLoseVisibility is the reason an op whose after is mayLoseVisibility gives, or "".
	mayLoseVisibility string
}

// compiledReference is the rule set of a column that holds another row's key.
type compiledReference struct {
	column string
	set    *compiledRuleSet
}

type compiledWrites struct {
	// tiers are the resource's tiers, then those only write rules read.
	tiers []*tierEntry
	ops   map[string]*compiledOp
	// opNames are create, delete, then the named ops by name.
	opNames []string
	target  *compiledView
	// references are by column name.
	references []compiledReference
	create     *compiledRuleSet
	update     *compiledRuleSet
	remove     *compiledRuleSet
	// scopedBy is the key column upserts are scoped by, or "" when the resource has no upserts; scoped is its
	// reference's rule set, which checking the policy requires.
	scopedBy string
	scoped   *compiledRuleSet
}

// setSite is one rule set of a resource's writes, where it sits, and whether its rules see an update's change.
type setSite struct {
	path     string
	set      *ruleSetDoc
	isChange bool
}

// writeSets lists a resource's write rule sets in the order every walk goes: references by column, groups by name
// (a group's rules, its transitions in order, or leave then enter), then create, update and delete.
func writeSets(path string, writes *writesDoc) []setSite {
	var sites []setSite

	for _, column := range sortedKeys(writes.references) {
		set := writes.references[column]
		sites = append(sites, setSite{path: path + "/references/" + column, set: &set, isChange: false})
	}

	for _, name := range sortedKeys(writes.groups) {
		sites = append(sites, groupSets(path+"/groups/"+name, writes.groups[name])...)
	}

	return append(sites,
		setSite{path: path + "/create/rules", set: &writes.create, isChange: false},
		setSite{path: path + "/update", set: &writes.update, isChange: true},
		setSite{path: path + "/delete", set: &writes.remove, isChange: false})
}

// groupSets are a group's rule sets: its rules, each transition's, or leave then enter. The rules of plain groups and
// transitions see the change.
func groupSets(pointer string, group *groupDoc) []setSite {
	if group.kind == transitionGroup {
		sites := make([]setSite, len(group.transitions))
		for index := range group.transitions {
			sites[index] = setSite{
				path: pointer + "/transitions/" + strconv.Itoa(index) + "/rules",
				set:  &group.transitions[index].rules, isChange: true,
			}
		}

		return sites
	}

	if group.kind == moveGroup {
		return []setSite{
			{path: pointer + "/leave", set: &group.leave, isChange: false},
			{path: pointer + "/enter", set: &group.enter, isChange: false},
		}
	}

	return []setSite{{path: pointer + "/rules", set: &group.rules, isChange: true}}
}

func (a *analyzer) checkWriteDeclarations(resource *compiledResource) error {
	writes := resource.doc.writes
	path := "/resources/" + resource.name + "/writes"

	if _, ok := resource.views[writes.target]; !ok {
		return meaningError(path+"/target", "%s has no view %q", resource.name, writes.target)
	}

	for _, column := range sortedKeys(writes.references) {
		typ, ok := resource.columns[column]
		if !ok {
			return meaningError(path+"/references/"+column, "%s has no column %q", resource.name, column)
		}

		if typ.kind != scalarType {
			return meaningError(path+"/references/"+column, "a foreign key is a scalar, and %s is a set", column)
		}
	}

	if err := checkGroups(resource, path); err != nil {
		return err
	}

	return checkOps(resource, path)
}

func checkGroups(resource *compiledResource, path string) error {
	writes := resource.doc.writes
	groupOf := map[string]string{}

	for _, name := range sortedKeys(writes.groups) {
		if err := checkGroup(resource, name, path+"/groups/"+name, groupOf); err != nil {
			return err
		}
	}

	for _, column := range resource.columnNames {
		if _, ok := groupOf[column]; !ok && !resource.immutable[column] {
			return meaningError(path+"/groups", "%s isn't immutable, so it must be in a group", column)
		}
	}

	return nil
}

// checkGroup checks a group's columns are mutable columns in no group before it, and its transitions.
func checkGroup(resource *compiledResource, name, pointer string, groupOf map[string]string) error {
	group := resource.doc.writes.groups[name]

	for index, column := range group.columns {
		columnAt := pointer + "/columns/" + strconv.Itoa(index)

		if _, ok := resource.columns[column]; !ok {
			return meaningError(columnAt, "%s has no column %q", resource.name, column)
		}

		if resource.immutable[column] {
			return meaningError(columnAt, "%s is immutable, so no update changes it", column)
		}

		if earlier, ok := groupOf[column]; ok {
			return meaningError(columnAt, "%s is already in group %s", column, earlier)
		}

		groupOf[column] = name
	}

	if group.kind != transitionGroup {
		return nil
	}

	return checkTransitions(resource, group, pointer)
}

func checkTransitions(resource *compiledResource, group *groupDoc, pointer string) error {
	if len(group.columns) != 1 {
		return meaningError(pointer+"/columns", "a transition table is over exactly one column")
	}

	typ := resource.columns[group.columns[0]]
	if typ.kind != scalarType || typ.nullable || typ.scalar == scalarTimestamp {
		return meaningError(pointer+"/columns/0", "a transition table's column is a string, integer or boolean that "+
			"isn't nullable, not %s", typ.name())
	}

	for index := range group.transitions {
		if err := checkTransition(group, index, typ.scalar, pointer+"/transitions/"+strconv.Itoa(index)); err != nil {
			return err
		}
	}

	return nil
}

// checkTransition checks a transition's ends are of the column's type, change it, and aren't listed before.
func checkTransition(group *groupDoc, index int, scalar, pointer string) error {
	transition := group.transitions[index]
	if literalScalar(transition.from) != scalar {
		return meaningError(pointer+"/from", "must be a %s, as %s is", scalar, group.columns[0])
	}

	if literalScalar(transition.to) != scalar {
		return meaningError(pointer+"/to", "must be a %s, as %s is", scalar, group.columns[0])
	}

	if transition.from == transition.to {
		return meaningError(pointer, "a transition changes the value")
	}

	for _, earlier := range group.transitions[:index] {
		if earlier.from == transition.from && earlier.to == transition.to {
			return meaningError(pointer, "the transition is listed twice")
		}
	}

	return nil
}

func literalScalar(value any) string {
	switch value.(type) {
	case string:
		return scalarString
	case bool:
		return scalarBoolean
	default:
		return scalarInteger
	}
}

var reservedOps = []string{keyCreate, keyDelete, keyUpsert} //nolint:gochecknoglobals // Never changed

func checkOps(resource *compiledResource, path string) error {
	writes := resource.doc.writes

	for _, name := range sortedKeys(writes.ops) {
		if err := checkOp(resource, name, path+"/ops/"+name); err != nil {
			return err
		}
	}

	if err := checkAfter(resource, writes.createAt, path+"/create/after"); err != nil {
		return err
	}

	for _, reserved := range []string{keyCreate, keyDelete} {
		if _, ok := resource.views[reserved]; ok {
			return meaningError(path, "%s has a view named %q, and ops share the scope's names", resource.name,
				reserved)
		}
	}

	return checkUpsert(resource, path+"/upsert/scopedBy")
}

func checkOp(resource *compiledResource, name, pointer string) error {
	writes := resource.doc.writes

	if slices.Contains(reservedOps, name) {
		return meaningError(pointer, "%q is reserved: create, delete and upsert aren't named updates", name)
	}

	if _, ok := resource.views[name]; ok {
		return meaningError(pointer, "%s has a view named %q, and ops share the scope's names", resource.name, name)
	}

	for index, group := range writes.ops[name].groups {
		if _, ok := writes.groups[group]; !ok {
			return meaningError(pointer+"/groups/"+strconv.Itoa(index), "%s has no group %q", resource.name, group)
		}
	}

	return checkAfter(resource, writes.ops[name].after, pointer+"/after")
}

func checkUpsert(resource *compiledResource, pointer string) error {
	writes := resource.doc.writes

	if writes.scopedBy == "" {
		return nil
	}

	if !slices.Contains(resource.key, writes.scopedBy) {
		return meaningError(pointer, "%s isn't a key column of %s", writes.scopedBy, resource.name)
	}

	if _, ok := writes.references[writes.scopedBy]; !ok {
		return meaningError(pointer, "%s has no reference rule", writes.scopedBy)
	}

	return nil
}

func checkAfter(resource *compiledResource, after afterDoc, pointer string) error {
	if after.keepsVisible == "" {
		return nil
	}

	if _, ok := resource.views[after.keepsVisible]; !ok {
		return meaningError(pointer+"/keepsVisible", "%s has no view %q", resource.name, after.keepsVisible)
	}

	return nil
}

// writeSites checks rule names are distinct within each set's deny rules, then its allow rules, and lists the sets'
// rules, deny rules first in each.
func writeSites(sets []setSite) ([]*ruleSite, error) {
	var sites []*ruleSite

	for _, set := range sets {
		if err := checkNames(ruleNames(set.set.deny), set.path+"/deny"); err != nil {
			return nil, err
		}

		if err := checkNames(ruleNames(set.set.allow), set.path+"/allow"); err != nil {
			return nil, err
		}

		sites = appendSites(sites, RuleDeny, set.set.deny, set.path+"/deny", set.isChange)
		sites = appendSites(sites, RuleAllow, set.set.allow, set.path+"/allow", set.isChange)
	}

	return sites, nil
}

// compileWrites checks a resource's writes mean something (SPEC.md section 14.1) and compiles their rules against the
// write tiers: the resource's tiers, then what only write rules read.
func (a *analyzer) compileWrites(scope *resourceScope, resource *compiledResource, viewRefs refs) (
	*compiledWrites, error,
) {
	if err := a.checkWriteDeclarations(resource); err != nil {
		return nil, err
	}

	path := "/resources/" + resource.name + "/writes"
	sets := writeSets(path, resource.doc.writes)

	sites, err := writeSites(sets)
	if err != nil {
		return nil, err
	}

	reads, err := scope.collectSites(sites)
	if err != nil {
		return nil, err
	}

	extra := refs{}

	for ref, condition := range reads.referenced {
		if _, ok := viewRefs[ref]; !ok {
			extra[ref] = condition
		}
	}

	tiers := slices.Concat(resource.tiers, scope.buildTiers(extra, reads.denyReferenced))
	tierOf := tierNumbers(tiers)

	compiler := &ruleCompiler{
		scope: scope, index: resource.index, tiers: tiers, tierOf: tierOf, code: a.compileCode(resource, tierOf),
	}
	compiled := map[string]*compiledRule{}

	for index, site := range sites {
		rule, err := compiler.compile(site, reads.siteRefs[index])
		if err != nil {
			return nil, err
		}

		compiled[site.path] = rule
		if rule.kind == RuleDeny {
			a.requireSources(resource.name, rule, tiers)
		}
	}

	return compileOps(resource, sets, compiled, tiers), nil
}

// opCompiler lists the views a write op's decision may read.
type opCompiler struct {
	resource *compiledResource
	path     string
	ruleSets map[string]*compiledRuleSet
	tiers    []*tierEntry
}

// reached lists the views first (those named), then those the rules of the sets at paths delegate to, deny rules first
// in each, in tier order, each once.
func (c *opCompiler) reached(first, paths []string) []string {
	views := newOrderedSet()

	for _, view := range first {
		if view != "" {
			views.add(c.resource.name + "." + view)
		}
	}

	for _, pointer := range paths {
		for _, rule := range slices.Concat(c.ruleSets[pointer].deny, c.ruleSets[pointer].allow) {
			for _, target := range targetsOf(rule, c.tiers) {
				views.add(target)
			}
		}
	}

	return views.items
}

// namedOp compiles a named update: the columns of its groups (by group name), and the views of its target, its after
// view, `update`, its groups' rule sets and the references of its columns.
func (c *opCompiler) namedOp(name string) *compiledOp {
	writes := c.resource.doc.writes
	named := writes.ops[name]
	groups := slices.Clone(named.groups)
	slices.SortFunc(groups, byCodeUnit)

	columns := newOrderedSet()
	paths := []string{c.path + "/update"}

	for _, group := range slices.Compact(groups) {
		for _, column := range writes.groups[group].columns {
			columns.add(column)
		}

		for _, set := range groupSets(c.path+"/groups/"+group, writes.groups[group]) {
			paths = append(paths, set.path)
		}
	}

	for _, column := range sortedKeys(writes.references) {
		if columns.seen[column] {
			paths = append(paths, c.path+"/references/"+column)
		}
	}

	return &compiledOp{
		name: name, id: c.resource.name + "." + name, columns: columns.items,
		views:  c.reached([]string{writes.target, named.after.keepsVisible}, paths),
		groups: c.groups(slices.Compact(groups)), keepsVisible: c.resource.views[named.after.keepsVisible],
		mayLoseVisibility: named.after.mayLoseVisibility,
	}
}

// groups compiles the named groups' rule sets.
func (c *opCompiler) groups(names []string) []*compiledGroup {
	out := make([]*compiledGroup, len(names))

	for index, name := range names {
		group := c.resource.doc.writes.groups[name]
		pointer := c.path + "/groups/" + name
		compiled := &compiledGroup{
			name: name, kind: group.kind, columns: group.columns, rules: c.ruleSets[pointer+"/rules"],
			pairs: map[string]*compiledRuleSet{}, leave: c.ruleSets[pointer+"/leave"], enter: c.ruleSets[pointer+"/enter"],
		}

		for at, transition := range group.transitions {
			compiled.pairs[idOf([]any{transition.from, transition.to})] = c.ruleSets[pointer+"/transitions/"+strconv.Itoa(at)+"/rules"]
		}

		out[index] = compiled
	}

	return out
}

// compileOps lists each op's columns and the views its decision may read (SPEC.md section 14.1, "Description"):
// create, delete, then the named ops by name.
func compileOps(resource *compiledResource, sets []setSite, compiled map[string]*compiledRule,
	tiers []*tierEntry,
) *compiledWrites {
	compiler := &opCompiler{
		resource: resource, path: "/resources/" + resource.name + "/writes", ruleSets: map[string]*compiledRuleSet{},
		tiers: tiers,
	}

	for _, set := range sets {
		out := &compiledRuleSet{allow: nil, deny: nil}
		for index := range set.set.deny {
			out.deny = append(out.deny, compiled[set.path+"/deny/"+strconv.Itoa(index)])
		}

		for index := range set.set.allow {
			out.allow = append(out.allow, compiled[set.path+"/allow/"+strconv.Itoa(index)])
		}

		compiler.ruleSets[set.path] = out
	}

	writes := resource.doc.writes
	creating := make([]string, 0, len(writes.references)+1)
	creating = append(creating, compiler.path+"/create/rules")

	for _, column := range sortedKeys(writes.references) {
		creating = append(creating, compiler.path+"/references/"+column)
	}

	out := &compiledWrites{
		tiers: tiers, ops: map[string]*compiledOp{}, opNames: []string{keyCreate, keyDelete},
		target: resource.views[writes.target], references: nil, create: compiler.ruleSets[compiler.path+"/create/rules"],
		update: compiler.ruleSets[compiler.path+"/update"], remove: compiler.ruleSets[compiler.path+"/delete"],
		scopedBy: writes.scopedBy, scoped: compiler.ruleSets[compiler.path+"/references/"+writes.scopedBy],
	}

	for _, column := range sortedKeys(writes.references) {
		out.references = append(out.references, compiledReference{
			column: column, set: compiler.ruleSets[compiler.path+"/references/"+column],
		})
	}

	out.ops[keyCreate] = &compiledOp{
		name: keyCreate, id: resource.name + ".create", columns: []string{},
		views:  compiler.reached([]string{writes.createAt.keepsVisible}, creating),
		groups: nil, keepsVisible: resource.views[writes.createAt.keepsVisible],
		mayLoseVisibility: writes.createAt.mayLoseVisibility,
	}
	out.ops[keyDelete] = &compiledOp{
		name: keyDelete, id: resource.name + ".delete", columns: []string{},
		views:  compiler.reached([]string{writes.target}, []string{compiler.path + "/delete"}),
		groups: nil, keepsVisible: nil, mayLoseVisibility: "",
	}

	for _, name := range sortedKeys(writes.ops) {
		out.ops[name] = compiler.namedOp(name)
		out.opNames = append(out.opNames, name)
	}

	return out
}
