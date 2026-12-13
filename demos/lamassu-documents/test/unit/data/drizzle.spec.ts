import { sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { fromPostgresQuery } from '@leyman/demo-lamassu-documents';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';

suite('fromPostgresQuery', () => {
    const dialect = new PgDialect();

    test('Renumbers each placeholder in the query around it, as a parameter of its value', () => {
        // A column bound as `workspace$2` holds what looks like a placeholder, and stays a name
        const where = fromPostgresQuery({
            text: 't."workspace$2" = $1 AND t.b = ANY($2) AND t.c > $3',
            values: ['v1', 'v2', 'v3'],
            strings: ['t."workspace$2" = ', ' AND t.b = ANY(', ') AND t.c > ', ''],
        });

        const { sql: text, params } = dialect.sqlToQuery(
            sql`SELECT 1 FROM t WHERE t.z = ${'z'} AND ${where}`
        );

        expect({ text, params }).to.deep.equal({
            text: 'SELECT 1 FROM t WHERE t.z = $1 AND t."workspace$2" = $2 AND t.b = ANY($3) AND t.c > $4',
            params: ['z', 'v1', 'v2', 'v3'],
        });
    });

    test('Passes an array as one parameter', () => {
        const { sql: text, params } = dialect.sqlToQuery(
            fromPostgresQuery({ text: 'x = ANY($1)', values: [[1, 2]], strings: ['x = ANY(', ')'] })
        );

        expect({ text, params }).to.deep.equal({ text: 'x = ANY($1)', params: [[1, 2]] });
    });
});
