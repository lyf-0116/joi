'use strict';

const Code = require('@hapi/code');
const Lab = require('@hapi/lab');
const Joi = require('../..');
const Common = require('../../lib/common');


const { describe, it } = exports.lab = Lab.script();
const { expect } = Code;


const buildCase = (index, depth) => {

    const suffix = `_${index}`;
    const switchKey = `switch${suffix}`;
    const quantityKey = `quantity${suffix}`;
    const entryId = `Entry${suffix}`;
    const rootKey = `rootEntry${suffix}`;
    const deepKey = `deep${suffix}`;
    const entryKey = `entry${suffix}`;

    // One reusable entry definition, authored with the reference offset counted from
    // the root placement (quantity -> root entry -> request switch).
    const entry = Joi.object({
        [quantityKey]: Joi.number().integer().min(1)
            .when(`...${switchKey}`, { is: true, then: Joi.required() })
    })
        .id(entryId)
        .tag(`entry-tag${suffix}`);

    const wrapKeys = [];
    let deep = Joi.object({ [entryKey]: entry });
    for (let i = depth; i >= 1; --i) {
        const wrapKey = `wrap${i}${suffix}`;
        wrapKeys.unshift(wrapKey);
        deep = Joi.object({ [wrapKey]: deep });
    }

    // The same entry reference is mounted at the root and inside a nested object.
    const root = Joi.object({
        [switchKey]: Joi.boolean(),
        [rootKey]: entry,
        [deepKey]: deep
    }).id(`Root${suffix}`);

    const rootPrefix = [rootKey];
    const deepPrefix = [deepKey, ...wrapKeys, entryKey];

    const deepValue = (item) => {

        let node = { [entryKey]: item };
        for (let i = depth; i >= 1; --i) {
            node = { [`wrap${i}${suffix}`]: node };
        }

        return { [deepKey]: node };
    };

    const invalid = {
        [switchKey]: true,
        [rootKey]: {},
        ...deepValue({})
    };
    const off = {
        [switchKey]: false,
        [rootKey]: { [quantityKey]: 1 },
        ...deepValue({ [quantityKey]: 2 })
    };
    const valid = {
        [switchKey]: true,
        [rootKey]: { [quantityKey]: 1 },
        ...deepValue({ [quantityKey]: 2 })
    };
    const withoutSwitch = {
        [rootKey]: {},
        ...deepValue({})
    };

    return {
        suffix, switchKey, quantityKey, entryId, entry, root, deep,
        rootPrefix, deepPrefix, invalid, off, valid, withoutSwitch
    };
};

const requiredDetails = (result) => (result.error ? result.error.details.filter((detail) => detail.type === 'any.required') : []);

const requiredPath = (details, prefix, quantityKey) => {

    const wanted = [...prefix, quantityKey].join('.');
    const match = details.find((detail) => detail.message === `"${wanted}" is required`);
    return match ? { path: match.path, key: match.context.key, message: match.message } : null;
};


describe('shared schema reuse', () => {

    it('reports the same required error at the root and at every deeper mount', () => {

        for (const depth of [0, 1, 2, 3, 4]) {
            const testCase = buildCase(100 + depth, depth);
            const result = testCase.root.validate(testCase.invalid, { abortEarly: false });
            const details = requiredDetails(result);

            expect(details).to.have.length(2);

            const rootError = requiredPath(details, testCase.rootPrefix, testCase.quantityKey);
            const deepError = requiredPath(details, testCase.deepPrefix, testCase.quantityKey);

            expect(rootError).to.not.equal(null);
            expect(deepError).to.not.equal(null);
            expect(rootError.key).to.equal(testCase.quantityKey);
            expect(deepError.key).to.equal(testCase.quantityKey);
            expect(rootError.path).to.equal([...testCase.rootPrefix, testCase.quantityKey]);
            expect(deepError.path).to.equal([...testCase.deepPrefix, testCase.quantityKey]);
        }
    });

    it('stays silent on both mounts when the switch is off or the quantity is filled', () => {

        const testCase = buildCase(200, 3);

        expect(testCase.root.validate(testCase.off, { abortEarly: false }).error).to.not.exist();
        expect(testCase.root.validate(testCase.valid, { abortEarly: false }).error).to.not.exist();

        const missingSwitch = testCase.root.validate(testCase.withoutSwitch, { abortEarly: false });
        expect(requiredDetails(missingSwitch)).to.have.length(0);
    });

    it('preserves depth parity after describing and building the definition', () => {

        const testCase = buildCase(300, 2);
        const described = JSON.parse(JSON.stringify(testCase.root.describe()));
        const rebuilt = Joi.build(described);

        const result = rebuilt.validate(testCase.invalid, { abortEarly: false });
        const details = requiredDetails(result);

        expect(details).to.have.length(2);
        expect(requiredPath(details, testCase.rootPrefix, testCase.quantityKey)).to.not.equal(null);
        expect(requiredPath(details, testCase.deepPrefix, testCase.quantityKey)).to.not.equal(null);

        expect(rebuilt.validate(testCase.off, { abortEarly: false }).error).to.not.exist();
        expect(rebuilt.validate(testCase.valid, { abortEarly: false }).error).to.not.exist();
    });

    it('extracts the named sub-definition as the same reference and validates it alone', () => {

        const testCase = buildCase(400, 2);
        const extracted = testCase.root.extract(testCase.entryId);

        expect(extracted === testCase.entry).to.be.true();
        expect(extracted.validate({}, { abortEarly: false }).error).to.not.exist();
        expect(extracted.validate({ [testCase.quantityKey]: 1 }, { abortEarly: false }).error).to.not.exist();
    });

    it('validates an extracted top-level conditional definition without an outer scope', () => {

        const switchKey = 'topSwitch_401';
        const quantityKey = 'topQuantity_401';
        const shared = Joi.object({
            [quantityKey]: Joi.number()
        })
            .id('TopEntry_401')
            .when(`...${switchKey}`, {
                is: true,
                then: Joi.object({ [quantityKey]: Joi.required() })
            });

        const root = Joi.object({
            [switchKey]: Joi.boolean(),
            rootEntry: shared,
            nested: Joi.object({ entry: shared })
        });

        expect(root.extract('TopEntry_401') === shared).to.be.true();
        expect(shared.validate({ [quantityKey]: 1 }, { abortEarly: false }).error).to.not.exist();
        expect(shared.validate({}, { abortEarly: false }).error).to.not.exist();
    });

    it('keeps the root value authoritative after deep validation and key reordering', () => {

        const testCase = buildCase(500, 3);

        testCase.entry.validate({}, { abortEarly: false });
        const afterDeep = testCase.root.validate(testCase.invalid, { abortEarly: false });
        const rootError = requiredPath(requiredDetails(afterDeep), testCase.rootPrefix, testCase.quantityKey);

        expect(rootError).to.not.equal(null);
        expect(rootError.path).to.equal([...testCase.rootPrefix, testCase.quantityKey]);

        const deepChild = testCase.root.$_terms.keys.find((child) => child.key === testCase.deepPrefix[0]).schema;
        const rootChild = testCase.root.$_terms.keys.find((child) => child.key === testCase.rootPrefix[0]).schema;
        const reordered = Joi.object({
            [testCase.deepPrefix[0]]: deepChild,
            [testCase.switchKey]: Joi.boolean(),
            [testCase.rootPrefix[0]]: rootChild
        }).id('RootReordered');

        const reorderedResult = reordered.validate(testCase.invalid, { abortEarly: false });
        expect(requiredDetails(reorderedResult)).to.have.length(2);
    });

    it('tracks reused schemas without treating non-schema values as registrations', () => {

        expect(Common.isReused({})).to.be.false();
        Common.noteReuse(null);
        Common.noteReuse(undefined);
        Common.noteReuse(42);

        const schema = Joi.object({ a: Joi.any() });
        expect(Common.isReused(schema)).to.be.false();
        Common.noteReuse(schema);
        expect(Common.isReused(schema)).to.be.false();
        Common.noteReuse(schema);
        expect(Common.isReused(schema)).to.be.true();
    });

    it('keeps all 200 generated definitions consistent across the three axes', { timeout: 30000 }, () => {

        const mismatches = [];

        for (let i = 0; i < 200; ++i) {
            const testCase = buildCase(i, 2 + (i % 3));

            const live = testCase.root.validate(testCase.invalid, { abortEarly: false });
            const liveDetails = requiredDetails(live);
            if (liveDetails.length !== 2 ||
                !requiredPath(liveDetails, testCase.rootPrefix, testCase.quantityKey) ||
                !requiredPath(liveDetails, testCase.deepPrefix, testCase.quantityKey)) {
                mismatches.push({ index: i, axis: 'live', details: live.error && live.error.details });
                continue;
            }

            const rebuilt = Joi.build(JSON.parse(JSON.stringify(testCase.root.describe())));
            const roundtrip = rebuilt.validate(testCase.invalid, { abortEarly: false });
            const roundtripDetails = requiredDetails(roundtrip);
            if (roundtripDetails.length !== 2 ||
                !requiredPath(roundtripDetails, testCase.rootPrefix, testCase.quantityKey) ||
                !requiredPath(roundtripDetails, testCase.deepPrefix, testCase.quantityKey)) {
                mismatches.push({ index: i, axis: 'roundtrip', details: roundtrip.error && roundtrip.error.details });
            }

            const extracted = testCase.root.extract(testCase.entryId);
            if (extracted !== testCase.entry) {
                mismatches.push({ index: i, axis: 'extract-identity' });
            }

            const standalone = extracted.validate({}, { abortEarly: false });
            if (standalone.error) {
                mismatches.push({ index: i, axis: 'extract-standalone', details: standalone.error.details });
            }
        }

        expect(mismatches).to.equal([]);
    });
});
