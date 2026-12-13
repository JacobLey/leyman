import { sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { fromPostgresQuery } from '@leyman/demo-lamassu-documents';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';

suite('fromPostgresQuery', () => {
    const dialect = new PgDialect();

    test('Renumbers each placeholder in the query around it, as a parameter of its value', () => {
        const values = Array.from({ length: 11 }, (_, index) => `v${index + 1}`);
        const where = fromPostgresQuery({
            text: 't.a = $1 AND t.b = ANY($11) AND t.c > $2',
            values,
        });

        const { sql: text, params } = dialect.sqlToQuery(
            sql`SELECT 1 FROM t WHERE t.z = ${'z'} AND ${where}`
        );

        expect({ text, params }).to.deep.equal({
            text: 'SELECT 1 FROM t WHERE t.z = $1 AND t.a = $2 AND t.b = ANY($3) AND t.c > $4',
            params: ['z', 'v1', 'v11', 'v2'],
        });
    });

    test('Passes an array as one parameter', () => {
        const { sql: text, params } = dialect.sqlToQuery(
            fromPostgresQuery({ text: 'x = ANY($1)', values: [[1, 2]] })
        );

        expect({ text, params }).to.deep.equal({ text: 'x = ANY($1)', params: [[1, 2]] });
    });
});
