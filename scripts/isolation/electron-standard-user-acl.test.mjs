import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  aclHasPermission, aclLinesFor, hasBroadAcl, parseWhoAmI,
} from './electron-standard-user-acl.mjs';

const USER = 'S-1-5-21-1-2-3-1001';
const ACL = [
  `C:\\app ${USER}:(OI)(CI)(RX)`,
  '      BUILTIN\\Administrators:(OI)(CI)(F)',
  '      NT AUTHORITY\\SYSTEM:(OI)(CI)(F)',
  '',
].join('\r\n');

describe('P1-1 standard-user/ACL probe helpers', () => {
  it('classifies a medium-integrity Users-only account as standard', () => {
    const who = parseWhoAmI(
      '"desktop\\std","S-1-5-21-1-2-3-1001"\r\n',
      '"BUILTIN\\Users","Alias","S-1-5-32-545","Mandatory group, Enabled by default, Enabled group"\r\n'
        + '"Mandatory Label\\Medium Mandatory Level","Label","S-1-16-8192",""\r\n',
    );
    assert.deepEqual(who, {
      account: 'desktop\\std', userSid: USER, admin: false, highIntegrity: false,
      mediumIntegrity: true, usersGroup: true,
    });
  });

  it('fails closed for an administrators/high-integrity account', () => {
    const who = parseWhoAmI(
      '"desktop\\admin","S-1-5-21-1-2-3-500"\r\n',
      '"BUILTIN\\Administrators","Alias","S-1-5-32-544","Mandatory group, Enabled by default, Enabled group"\r\n'
        + '"Mandatory Label\\High Mandatory Level","Label","S-1-16-12288",""\r\n',
    );
    assert.equal(who.admin, true);
    assert.equal(who.highIntegrity, true);
  });

  it('detects read versus write grants for the exact user SID', () => {
    assert.equal(aclHasPermission(ACL, USER, ['RX']), true);
    assert.equal(aclHasPermission(ACL, USER, ['M', 'F', 'W']), false);
    assert.equal(aclLinesFor(ACL, USER).length, 1);
  });

  it('flags broad Everyone write grants but not read-only grants', () => {
    assert.equal(hasBroadAcl('C:\\root S-1-1-0:(OI)(CI)(F)\r\n'), true);
    assert.equal(hasBroadAcl('C:\\root Everyone:(OI)(CI)(M)\r\n'), true);
    assert.equal(hasBroadAcl('C:\\root Everyone:(OI)(CI)(RX)\r\n'), false);
    assert.equal(hasBroadAcl(ACL), false);
  });
});