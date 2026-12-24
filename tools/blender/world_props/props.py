"""The prop library: every world prop by id."""
import containers
import cover
import debris
import fixtures
import furniture
import nature
import services
import training
import vehicle

# The first prop to use a shared chart bakes it, so debris, which only borrows charts, stays last.
MODULES = [containers, cover, fixtures, furniture, nature, services, training, vehicle, debris]


def library():
    return [build() for module in MODULES for build in module.ALL]
