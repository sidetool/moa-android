package com.sidetool.moa.android.apk;

import android.os.ParcelFileDescriptor;

oneway interface IApkRunner {
    void run(in ParcelFileDescriptor input, in ParcelFileDescriptor output);
}
