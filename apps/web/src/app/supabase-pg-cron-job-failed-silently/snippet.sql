select vault.create_secret('https://spookyparticles.com/api/ping/YOUR_TOKEN', 'spooky_ping_nightly_cleanup');

select cron.schedule('nightly-cleanup', '0 3 * * *', $job$
  do $do$
  begin
    -- your job SQL goes here
    delete from sessions where expires_at < now();
    -- reached when the SQL above succeeded
    perform net.http_get((select decrypted_secret from vault.decrypted_secrets where name = 'spooky_ping_nightly_cleanup'));
  end
  $do$;
$job$);
