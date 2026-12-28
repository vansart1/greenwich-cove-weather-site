-- One row per Riverside YC reading, saved about every 10 minutes.
CREATE TABLE ryc_wind (
  obs_time INTEGER PRIMARY KEY,  -- unix seconds, as reported by the station
  avg_kt   REAL NOT NULL,        -- 10-minute average
  gust_kt  REAL NOT NULL,        -- 10-minute peak
  dir_deg  INTEGER               -- direction the wind is coming from
);
