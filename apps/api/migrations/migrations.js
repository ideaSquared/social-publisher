import journal from './meta/_journal.json';
import m0000 from './0000_init.sql';
import m0001 from './0001_add_meta_connections.sql';
import m0002 from './0002_organisation_wide_meta_connection.sql';
import m0003 from './0003_add_account_profile_url_and_nocase_name.sql';
import m0004 from './0004_add_facebook_pages.sql';
import m0005 from './0005_add_variant_deleted_at.sql';
import m0006 from './0006_add_discord_webhook_to_accounts.sql';
import m0007 from './0007_add_campaigns_post_details_approval_schedule.sql';
import m0008 from './0008_add_import_keys_and_imported_posts.sql';
import m0009 from './0009_add_campaign_period_and_posting_times.sql';
import m0010 from './0010_add_post_media.sql';
import m0011 from './0011_add_video_to_posts.sql';
import m0012 from './0012_add_import_key_scope.sql';
import m0013 from './0013_add_drafts.sql';
import m0014 from './0014_add_account_tests.sql';
import m0015 from './0015_add_campaign_suggestions.sql';
import m0016 from './0016_add_tiktok_connections.sql';
import m0017 from './0017_add_external_posts.sql';
import m0018 from './0018_add_handled_outside.sql';
import m0019 from './0019_add_youtube_connections.sql';
import m0020 from './0020_add_linkedin_connections.sql';
import m0021 from './0021_add_workspace_colour.sql';
import m0022 from './0022_add_trend_posts.sql';
import m0023 from './0023_add_draft_trends.sql';
import m0024 from './0024_add_draft_build_on.sql';
import m0025 from './0025_add_postiz_channel.sql';
import m0026 from './0026_add_awaiting_window.sql';
import m0027 from './0027_add_deletion_request.sql';
import m0028 from './0028_remove_trends.sql';
import m0029 from './0029_add_post_announcements.sql';
import m0030 from './0030_add_post_results.sql';
import m0031 from './0031_add_result_automatic.sql';

  export default {
    journal,
    migrations: {
      m0000,
m0001,
m0002,
m0003,
m0004,
m0005,
m0006,
m0007,
m0008,
m0009,
m0010,
m0011,
m0012,
m0013,
m0014,
m0015,
m0016,
m0017,
m0018,
m0019,
m0020,
m0021,
m0022,
m0023,
m0024,
m0025,
m0026,
m0027,
m0028,
m0029,
m0030,
m0031
    }
  }
  