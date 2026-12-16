package lamassutest

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"slices"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// RelationType is the type of a relational fact (SPEC.md section 1), which says what the fact reads from its
// relation's rows.
type RelationType string

// The types of a relational fact.
const (
	// SetRelation is a set: the elements of the matching rows.
	SetRelation RelationType = "set"
	// RecordRelation is a nullable record: the fields of the one matching row, or null for none.
	RecordRelation RelationType = "record"
	// BooleanRelation is a boolean: whether a row matches.
	BooleanRelation RelationType = "boolean"
)

// RelationRow is a row of the table a relational fact is read from, in the policy's terms: the fact's key columns,
// the subject for a keyAndSubject fact, and the element of a set or the fields of a record. A boolean's rows hold only
// the key (and subject).
type RelationRow struct {
	Key     map[string]any
	Subject any
	Element any
	Fields  map[string]any
}

// RelationCheck is what [CheckRelation] checks.
type RelationCheck struct {
	// Policy is the policy whose rules read the fact.
	Policy *lamassu.Policy
	// Resource is the resource the fact is of.
	Resource string
	// Fact is the relational fact's name.
	Fact string
	// Type is the fact's type, as the policy declares it. [lamassu.Policy.Describe] doesn't say it, so the check is
	// told.
	Type RelationType
	// Load is the fact's loader.
	Load lamassu.BatchLoader
	// Relation is every row of the fact's relation, as the test seeded it.
	Relation []RelationRow
	// Keys are the keys to ask for, each cut to the fact's key columns: when empty, those of Relation's rows.
	Keys []map[string]any
	// Subject is the subject a keyAndSubject fact is matched on, and the loader's: nil for none, which matches no
	// row.
	Subject any
	// Now is the loader's now.
	Now int64
}

// relationFact is what the check reads of the fact from the policy: its key columns and relation.
type relationFact struct {
	key      []string
	relation string
}

// CheckRelation checks a relational fact's loader against the rows of its relation: asked once for the distinct keys,
// in order, it answers for each what SPEC.md reads from the rows matching it (section 1): a set's elements in any
// order, the one record, or whether a row exists. A row matches on the fact's key columns, none of them null, and for
// a keyAndSubject fact on Subject too. A record or boolean with two rows for one key is a failure too, since a scope
// reads such a relation as one row (SPEC.md section 12). The fact must be one the policy's rules read, as
// [lamassu.Policy.Describe] lists it.
func CheckRelation(ctx context.Context, check RelationCheck) error {
	fact, err := check.fact()
	if err != nil {
		return err
	}

	keys := check.keys(fact)

	answers, err := check.Load(ctx, lamassu.LoaderContext{Subject: check.Subject, Now: check.Now}, keys)
	if err != nil {
		return fmt.Errorf("lamassutest: loading %s.%s: %w", check.Resource, check.Fact, err)
	}

	heading := fmt.Sprintf("The loader of %s.%s disagrees with its relation", check.Resource, check.Fact)
	if len(answers) != len(keys) {
		return report(heading, []string{fmt.Sprintf("answered %d keys, and was asked %d", len(answers), len(keys))})
	}

	failures := []string{}

	for index, key := range keys {
		if failure := check.compare(fact, key, answers[index]); failure != "" {
			failures = append(failures, textOf(key)+": "+failure)
		}
	}

	return report(heading, failures)
}

// fact finds the fact among the tiers of the resource and its writes, and checks the check's other arguments.
func (c *RelationCheck) fact() (relationFact, error) {
	if c.Policy == nil {
		return relationFact{}, usage("CheckRelation needs a policy")
	}

	if c.Load == nil {
		return relationFact{}, usage("CheckRelation needs a loader")
	}

	if !slices.Contains([]RelationType{SetRelation, RecordRelation, BooleanRelation}, c.Type) {
		return relationFact{}, usage("Type must be SetRelation, RecordRelation or BooleanRelation, not %q", c.Type)
	}

	resource, ok := c.Policy.Describe().Resources[c.Resource]
	if !ok {
		return relationFact{}, usage("the policy has no resource %q", c.Resource)
	}

	tiers := resource.Tiers
	if resource.Writes != nil {
		tiers = slices.Concat(tiers, resource.Writes.Tiers)
	}

	for _, tier := range tiers {
		if tier.Kind == "row" && tier.Name == c.Fact && tier.Relation != "" {
			return relationFact{key: tier.Key, relation: tier.Relation}, nil
		}
	}

	return relationFact{}, usage("%s.%s isn't a relational fact the policy's rules read", c.Resource, c.Fact)
}

// keys are the distinct keys to ask for, cut to the fact's key columns, in first-seen order.
func (c *RelationCheck) keys(fact relationFact) []map[string]any {
	asked := c.Keys
	if len(asked) == 0 {
		asked = make([]map[string]any, len(c.Relation))
		for index, row := range c.Relation {
			asked[index] = row.Key
		}
	}

	keys := []map[string]any{}
	ids := []string{}

	for _, key := range asked {
		cut := make(map[string]any, len(fact.key))
		for _, column := range fact.key {
			cut[column] = key[column]
		}

		if id := textOf(cut); !slices.Contains(ids, id) {
			ids = append(ids, id)
			keys = append(keys, cut)
		}
	}

	return keys
}

// compare is the failure of the loader's answer for a key, or "" when it answered what the relation holds.
func (c *RelationCheck) compare(fact relationFact, key map[string]any, answer lamassu.Answer) string {
	matching := c.matching(fact, key)

	if c.Type != SetRelation && len(matching) > 1 {
		return fmt.Sprintf("%d rows, where a %s fact reads at most one", len(matching), c.Type)
	}

	if !answer.Answered {
		return "the loader didn't answer it"
	}

	expected := c.expected(matching)

	answered, err := comparableText(answer.Value)
	if err != nil {
		return fmt.Sprintf("the loader answered %T, which isn't a value", answer.Value)
	}

	holds, _ := comparableText(expected)
	if answered == holds {
		return ""
	}

	return fmt.Sprintf("the loader answered %s, and the relation holds %s", textOf(answer.Value), textOf(expected))
}

// expected is the fact's value SPEC.md reads from the matching rows, of which a record or boolean has at most one.
func (c *RelationCheck) expected(matching []RelationRow) any {
	if c.Type == SetRelation {
		elements := make([]any, len(matching))
		for index, row := range matching {
			elements[index] = row.Element
		}

		return elements
	}

	if c.Type == BooleanRelation {
		return len(matching) == 1
	}

	if len(matching) == 1 && matching[0].Fields != nil {
		return matching[0].Fields
	}

	return nil
}

// matching are the relation's rows a key matches: on every key column, none of them null, and for a keyAndSubject
// fact on the subject, which must be given.
func (c *RelationCheck) matching(fact relationFact, key map[string]any) []RelationRow {
	for _, column := range fact.key {
		if key[column] == nil {
			return nil
		}
	}

	if fact.relation != "key" && c.Subject == nil {
		return nil
	}

	matching := []RelationRow{}

	for _, row := range c.Relation {
		if !sameOn(row.Key, key, fact.key) {
			continue
		}

		if fact.relation == "key" || textOf(row.Subject) == textOf(c.Subject) {
			matching = append(matching, row)
		}
	}

	return matching
}

// sameOn reports whether two objects hold equal values in the columns, as JSON writes them.
func sameOn(left, right map[string]any, columns []string) bool {
	for _, column := range columns {
		if textOf(left[column]) != textOf(right[column]) {
			return false
		}
	}

	return true
}

// comparableText writes a fact's value so that two equal values read the same: numbers as JSON writes them, and every
// list (a set, which has no order) sorted and without repeats.
func comparableText(value any) (string, error) {
	text, err := jsonText(value)
	if err != nil {
		return "", err
	}

	decoder := json.NewDecoder(bytes.NewReader([]byte(text)))
	decoder.UseNumber()

	var parsed any

	// It reads what jsonText just wrote, which is JSON
	_ = decoder.Decode(&parsed)

	return jsonText(sortSets(parsed))
}

// sortSets sorts every list in a decoded JSON value by its elements' JSON, dropping repeats.
func sortSets(value any) any {
	switch typed := value.(type) {
	case []any:
		texts := []string{}
		elements := []any{}

		for _, element := range typed {
			sorted := sortSets(element)
			if text := textOf(sorted); !slices.Contains(texts, text) {
				texts = append(texts, text)
				elements = append(elements, sorted)
			}
		}

		slices.SortFunc(elements, func(left, right any) int { return cmp.Compare(textOf(left), textOf(right)) })

		return elements
	case map[string]any:
		out := make(map[string]any, len(typed))
		for name, field := range typed {
			out[name] = sortSets(field)
		}

		return out
	default:
		return value
	}
}
