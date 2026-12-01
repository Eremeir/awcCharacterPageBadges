/**
 * Validation for badges.jsonc. Checks that every challenge has a unique,
 * well-formed ID, a name, a non-empty list of valid character IDs, at least one HTTPS
 * image URL (with no URL used twice), and a valid forum thread ID. It also checks the
 * section comments (every badge sits under one, and they line up with the badges one for one),
 * that each LGCY badge has a current badge to pair with, and that the names the userscript
 * reads to work out availability can be read.
 *
 * Prints every problem found, then exits with code 1 if there were any (so it can gate
 * CI). On success it prints summary statistics. It does not make network requests;
 * validateURLs.js checks that the URLs actually respond.
 */
const fs = require("fs");
const PLACEHOLDER_URL = "https://cdn.awc.moe/static/web/images/badge-placeholder.png";	//Shared by many badges, so exempt from the uniqueness check

const {parseJSONC, readLayout} = require("./buildJSON.js");	//The same JSONC reader and section-comment reader the build uses, so the two cannot disagree

const text = fs.readFileSync("badges.jsonc", "utf8");
const data = parseJSONC(text);

/* ---------------- URL UNIQUENESS ---------------- */
const seenBadgeURLs = new Map();	//URL -> ID of the challenge that first used it

/**
 * Checks that a badge URL has not already been used by another challenge, placeholders excluded.
 *
 * @param {string|undefined} url The URL to check.
 * @param {string} challengeID Challenge being validated, for error messages and tracking.
 * @param {string} type "image" or "animated"; used in the error message only.
 * @returns {boolean} False (after logging an error) if the URL is a duplicate.
 */
function validateUniqueURL(url, challengeID, type) {
	if(!url || url === PLACEHOLDER_URL) { return true; }

	const existing = seenBadgeURLs.get(url);
	if(existing) {
		console.error(`Duplicate ${type} URL on ${challengeID} (already used by ${existing})`);
		return false;
	}
	seenBadgeURLs.set(url, challengeID);
	return true;
}

if(!Array.isArray(data.challenges)) {
	console.error("Database must contain a challenges array.");
	process.exit(1);	//Without a challenges array there's nothing to check
}

/* ---------------- CHALLENGE VALIDATION ---------------- */
const seenIDs = new Set();
let errors = 0;	//Problems are counted rather than aborting on the first, so one run reports everything

for(const challenge of data.challenges) {
	//ID: must exist, be unique, and be a letter followed by letters/digits/underscores/hyphens
	if(typeof challenge.id !== "string" || !challenge.id.trim()) {
		console.error(`Missing or invalid ID: ${challenge.name ?? "(unnamed challenge)"}`);
		errors++;
		continue;
	}
	if(seenIDs.has(challenge.id)) {
		console.error(`Duplicate ID: ${challenge.id}`);
		errors++;
	}
	seenIDs.add(challenge.id);
	if(!/^[A-Za-z][A-Za-z0-9_-]*$/.test(challenge.id)) {
		console.error(`Invalid ID format: ${challenge.id}`);
		errors++;
	}

	if(typeof challenge.name !== "string" || !challenge.name.trim()) {
		console.error(`Invalid name on ${challenge.id}`);
		errors++;
	}
	if(!Array.isArray(challenge.characters)) {
		console.error(`Invalid characters array on ${challenge.id}`);
		errors++;
		continue;
	}
	if(challenge.characters.length === 0) {
		console.error(`Empty character list on ${challenge.id}`);
		errors++;
	}

	// Character validation: each must be a positive integer AniList ID, with no repeats within a challenge
	const seenCharacters = new Set();
	for(const characterID of challenge.characters) {
		if(!Number.isInteger(characterID) || characterID <= 0) {
			console.error(`Invalid character ID "${characterID}" on ${challenge.id}`);
			errors++;
		}

		if(seenCharacters.has(characterID)) {
			console.error(`Duplicate character ID "${characterID}" on ${challenge.id}`);
			errors++;
		}
		seenCharacters.add(characterID);
	}

	//Static image: Must be a string holding a unique HTTPS link
	if(challenge.image !== undefined) {
		if(typeof challenge.image !== "string" || !challenge.image.trim()) {
			console.error(`Invalid image on ${challenge.id}`);
			errors++;
		}
		else if(!/^https:\/\//.test(challenge.image)) {
			console.error(`Image URL must use HTTPS on ${challenge.id}`);
			errors++;
		}
		else if(!validateUniqueURL(challenge.image, challenge.id, "image")) { errors++; }
	}

	//Animated imagez: Must be a string holding a unique HTTPS link
	if(challenge.animated !== undefined && (typeof challenge.animated !== "string" || !challenge.animated.trim())) {
		console.error(`Invalid animated image URL on ${challenge.id}`);
		errors++;
	}
	if(challenge.animated && !/^https:\/\//.test(challenge.animated)) {
		console.error(`Animated image URL must use HTTPS on ${challenge.id}`);
		errors++;
	} else if(challenge.animated && !validateUniqueURL(challenge.animated, challenge.id, "animated")) { errors++; }

	//Enforce having a display field
	if(!challenge.image && !challenge.animated) {
		console.error(`Challenge must have image or animated URL on ${challenge.id}`);
		errors++;
	}

	//Thread ID is used to build the AniList forum link
	if(!Number.isInteger(challenge.thread) || challenge.thread <= 0) {
		console.error(`Invalid thread on ${challenge.id}`);
		errors++;
	}
}

/* ---------------- LAYOUT AND NAME VALIDATION ---------------- */
/**
 * Checks that every badge whose availability the userscript works out from its name has a name it can read. The patterns here mirror closingTime()
 * in awcChallengerPageBadges.user.js and must be kept in step with it. The script counts a name it cannot read as always open, and only says so in the browser console.
 *
 * Unreadable names, and Combined badges with no Timed badge to pair with, are errors. A Timed badge with no Combined one is only a warning.
 *
 * @param {Array<{id: string, name: string}>} challenges The database entries.
 * @param {Array<{name: string, media: string|null, group: string|null}>} layout From readLayout(), one entry per challenge in the same order.
 * @returns {string[]} One message per error. Warnings are printed here.
 */
function checkAvailabilityNames(challenges, layout) {
	const MONTH_NAMES = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
	const problems = [];
	const staffPicks = [];	//Every badge in the Staff Picks group, with the year in its name if it has one
	const bad = (challenge, expected) => problems.push(`${challenge.id} ("${challenge.name}"): expected a name like ${expected}, so the userscript would count it as always open.`);

	challenges.forEach((challenge, i) => {
		const where = `${layout[i].media ?? ""}/${layout[i].name}`;
		const name = challenge.name;
		if(where === "Anime/Monthly") {
			const match = /^([A-Za-z]+) (\d{4}) Monthly/.exec(name);
			if(!match || !MONTH_NAMES.includes(match[1].slice(0, 3).toLowerCase())) { bad(challenge, '"November 2026 Monthly"'); }
		} else if(where === "Anime/Seasonal") {
			if(!/^(Winter|Spring|Summer|Fall) (\d{4})/.test(name)) { bad(challenge, '"Fall 2026 ..." (Winter, Spring, Summer or Fall, then the year)'); }
		} else if(where === "Anime/Special" && layout[i].group === "Staff Picks") {
			const year = /Staff Picks Challenge:\s*(\d{4})/.exec(name)?.[1];
			if(!year && !/Hanamaru|\(Combined\)/i.test(name)) { bad(challenge, '"Staff Picks Challenge: 2026 (Timed Mode)"'); }	//Combined names are checked below, more strictly
			staffPicks.push({challenge, year});
		} else if(layout[i].name === "End of Year") {
			if(!/^(\d{4}) Yearly/.test(name)) { bad(challenge, '"2026 Yearly ..."'); }
		}
	});

	const named = (year, mode) => staffPicks.some(entry => entry.challenge.name === `Staff Picks Challenge: ${year} (${mode})`);
	for(const {challenge, year} of staffPicks) {
		if(/\(Combined\)/.test(challenge.name)) {	//The script keeps a Combined badge open for whoever owns that year's Timed one, and finds it by name
			const exact = /^Staff Picks Challenge: (\d{4}) \(Combined\)$/.exec(challenge.name)?.[1];
			if(!exact) { problems.push(`${challenge.id} ("${challenge.name}"): expected exactly "Staff Picks Challenge: 2026 (Combined)", which is how the userscript pairs it with the Timed badge.`); }
			else if(!named(exact, "Timed Mode")) { problems.push(`${challenge.id} ("${challenge.name}"): no "Staff Picks Challenge: ${exact} (Timed Mode)" badge to pair with, so it would close for everyone at the deadline.`); }
		} else if(/\(Timed Mode\)/.test(challenge.name) && named(year, "Hanamaru Mode") && !named(year, "Combined")) {
			console.warn(`Warning: ${challenge.id}: ${year} has Timed and Hanamaru Mode badges but no Combined one.`);
		}
	}
	return problems;
}

const layout = readLayout(text);
const layoutMismatch = layout.findIndex((entry, i) => entry.id !== data.challenges[i]?.id);
if(layout.length !== data.challenges.length || layoutMismatch !== -1) {
	console.error(`Could not match the section comments to the badges (found ${layout.length} IDs in the text, ${data.challenges.length} parsed${layoutMismatch === -1 ? "" : `, first difference at #${layoutMismatch + 1}: "${layout[layoutMismatch].id}" vs "${data.challenges[layoutMismatch]?.id}"`}).`);
	errors++;
} else {	//The checks below read the layout badge by badge, so they need it to line up
	for(const entry of layout.filter(entry => !entry.name)) {
		console.error(`Badge "${entry.id}" is not under any section comment.`);
		errors++;
	}
	const allIDs = new Set(data.challenges.map(challenge => challenge.id));
	for(const challenge of data.challenges) {	//Legacy badge: the same ID as the current one with LGCY on the end
		if(/LGCY$/.test(challenge.id) && !allIDs.has(challenge.id.replace(/LGCY$/, ""))) {
			console.error(`Legacy badge "${challenge.id}" has no current badge "${challenge.id.replace(/LGCY$/, "")}" to pair with`);
			errors++;
		}
	}
	if(layout.every(entry => entry.name) && data.challenges.every(challenge => typeof challenge.name === "string")) {
		for(const message of checkAvailabilityNames(data.challenges, layout)) {
			console.error(message);
			errors++;
		}
	}
}

if(errors > 0) {
	console.error(`\nValidation failed with ${errors} error(s).`);
	process.exit(1);
}


/* ---------------- STATISTICS ---------------- */
const uniqueCharacters = new Set();
let placeholderCount = -1;	// Intentional display of the Placeholder Nico Badge

for(const challenge of data.challenges) {
	for(const characterID of challenge.characters) {
		uniqueCharacters.add(characterID);
	}
	if(challenge.image === PLACEHOLDER_URL || challenge.animated === PLACEHOLDER_URL) { placeholderCount++; }
}

const animatedCount = data.challenges.filter(c => c.animated).length;
const unofficialCount = data.challenges.filter(c => c.unofficial).length;
console.log(`Validation passed. Checked ${data.challenges.length} challenges.`);
console.log(`\tUnique characters: ${uniqueCharacters.size}`);
console.log(`\tAnimated badges: ${animatedCount}`);
console.log(`\tPlaceholder badges: ${placeholderCount}`);
console.log(`\tUnofficial badges: ${unofficialCount}`);
