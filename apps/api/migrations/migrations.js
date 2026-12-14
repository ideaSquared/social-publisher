import journal from './meta/_journal.json';
import m0000 from './0000_init.sql';
import m0001 from './0001_add_meta_connections.sql';
import m0002 from './0002_organisation_wide_meta_connection.sql';
import m0003 from './0003_add_account_profile_url_and_nocase_name.sql';
import m0004 from './0004_add_facebook_pages.sql';
import m0005 from './0005_add_variant_deleted_at.sql';

  export default {
    journal,
    migrations: {
      m0000,
m0001,
m0002,
m0003,
m0004,
m0005
    }
  }
  