package test.moa.fixture;

import android.os.Process;
import eu.kanade.tachiyomi.animesource.model.AnimesPage;
import eu.kanade.tachiyomi.animesource.model.SAnime;
import eu.kanade.tachiyomi.animesource.model.SAnimeImpl;
import eu.kanade.tachiyomi.animesource.online.AnimeHttpSource;
import java.util.Collections;
import rx.Observable;

/** This is the only class in the fixture APK. All source APIs come from the host. */
public final class OfflineSource extends AnimeHttpSource {
    @Override public String getName() { return "Offline"; }
    @Override public String getLang() { return "en"; }
    @Override public String getBaseUrl() { return "https://example.invalid"; }
    @Override public boolean getSupportsLatest() { return false; }

    @Override public Observable<AnimesPage> fetchPopularAnime(int page) {
        if (!Process.isIsolated()) throw new AssertionError("Expected an isolated UID");
        SAnime row = new SAnimeImpl();
        row.setTitle("Offline " + page);
        row.setUrl("/offline/" + page);
        return Observable.just(new AnimesPage(Collections.singletonList(row), false));
    }
}
